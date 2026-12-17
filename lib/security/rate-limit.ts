import { NextResponse } from 'next/server'

// Limitador por IP en memoria del proceso. Se pierde al desplegar o reiniciar y
// cada instancia cuenta lo suyo: frena el machaqueo, no es un cupo global.

export const MAX_KEYS = 5000

// Un usuario real abre /login, acepta y entra: una o dos peticiones por intento.
// 60 en 10 minutos por IP y ruta no los toca nunca (ni una oficina entera tras
// una misma IP); a los 10 minutos del primer golpe el cubo se renueva solo.
export const AUTH_LIMIT = 60
export const AUTH_WINDOW_MS = 10 * 60 * 1000

type Bucket = { start: number; count: number; windowMs: number }
const buckets = new Map<string, Bucket>()

export function resetRateLimits() {
  buckets.clear()
}

export function bucketCount() {
  return buckets.size
}

/**
 * IP del cliente segun el proxy de confianza. `X-Forwarded-For` es una lista:
 * el primer salto lo escribe quien hace la peticion, asi que cambiarlo en cada
 * envio saltaria el limite. El que añade el proxy es el ULTIMO. En Vercel el
 * edge fija `x-real-ip`, que se prefiere. No tomar nunca `split(',')[0]`.
 * Sin IP fiable devuelve null: no hay cubo `desconocida` compartido, que
 * bloquearia a todos los anonimos a la vez.
 */
export function clientKey(headers: Headers, scope: string): string | null {
  const real = (headers.get('x-real-ip') ?? '').trim()
  const last = (headers.get('x-forwarded-for') ?? '')
    .split(',').map((part) => part.trim()).filter(Boolean).pop() ?? ''
  const ip = real || last
  return ip ? `${scope}:${ip}` : null
}

function purge(now: number) {
  for (const [key, bucket] of buckets) {
    if (now - bucket.start >= bucket.windowMs) buckets.delete(key)
  }
  // Map conserva el orden de insercion: caen primero las mas antiguas.
  for (const key of buckets.keys()) {
    if (buckets.size < MAX_KEYS) break
    buckets.delete(key)
  }
}

/** Gasta una peticion del cubo. `retryAfter` va en segundos. */
export function consume(key: string, limit: number, windowMs: number, now = Date.now()) {
  let bucket = buckets.get(key)
  if (bucket && now - bucket.start >= bucket.windowMs) {
    buckets.delete(key)
    bucket = undefined
  }
  if (!bucket) {
    // La cota se comprueba antes de insertar, no despues.
    if (buckets.size >= MAX_KEYS) purge(now)
    bucket = { start: now, count: 0, windowMs }
    buckets.set(key, bucket)
  }
  if (bucket.count >= limit) {
    return { ok: false as const, retryAfter: Math.max(1, Math.ceil((bucket.start + windowMs - now) / 1000)) }
  }
  bucket.count += 1
  return { ok: true as const, retryAfter: 0 }
}

/** 429 con Retry-After si la IP del cliente ha agotado el cubo; null si pasa. */
export function limitByIp(request: Request, scope: string, limit = AUTH_LIMIT, windowMs = AUTH_WINDOW_MS) {
  const key = clientKey(request.headers, scope)
  if (!key) return null
  const result = consume(key, limit, windowMs)
  if (result.ok) return null
  return NextResponse.json(
    { success: false, error: 'Too many requests' },
    { status: 429, headers: { 'Retry-After': String(result.retryAfter), 'Cache-Control': 'no-store' } },
  )
}
