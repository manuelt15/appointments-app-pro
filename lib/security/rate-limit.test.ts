import { beforeEach, describe, expect, it } from 'vitest'
import { AUTH_LIMIT, AUTH_WINDOW_MS, MAX_KEYS, bucketCount, clientKey, consume, resetRateLimits } from './rate-limit'

beforeEach(resetRateLimits)
const h = (o: Record<string, string>) => new Headers(o)

describe('clientKey', () => {
  it('prefiere x-real-ip', () => {
    expect(clientKey(h({ 'x-real-ip': '1.1.1.1', 'x-forwarded-for': '9.9.9.9, 2.2.2.2' }), 'a')).toBe('a:1.1.1.1')
  })
  it('toma el ULTIMO salto de x-forwarded-for, no el que escribe el cliente', () => {
    expect(clientKey(h({ 'x-forwarded-for': '6.6.6.6, 2.2.2.2' }), 'a')).toBe('a:2.2.2.2')
  })
  it('sin cabeceras no hay clave (sin cubo compartido)', () => {
    expect(clientKey(h({}), 'a')).toBeNull()
  })
  it('separa por ambito: la misma IP en dos rutas son dos cubos', () => {
    const headers = h({ 'x-real-ip': '1.1.1.1' })
    expect(clientKey(headers, 'consent-get')).not.toBe(clientKey(headers, 'consent-post'))
  })
})

describe('politica del limitador', () => {
  it('fija 60 peticiones por IP y ruta en 10 minutos y una cota de 5000 claves', () => {
    expect(AUTH_LIMIT).toBe(60)
    expect(AUTH_WINDOW_MS).toBe(10 * 60 * 1000)
    expect(MAX_KEYS).toBe(5000)
  })
})

describe('consume', () => {
  it('corta al pasar el limite y da Retry-After en segundos', () => {
    for (let i = 0; i < 3; i++) expect(consume('k', 3, 600_000, 1000).ok).toBe(true)
    expect(consume('k', 3, 600_000, 1000 + 30_000)).toEqual({ ok: false, retryAfter: 570 })
  })
  it('se renueva al acabar la ventana', () => {
    for (let i = 0; i < 4; i++) consume('k', 3, 1000, 0)
    expect(consume('k', 3, 1000, 1000).ok).toBe(true)
  })
  it('5001 claves distintas dejan el Map en MAX_KEYS', () => {
    for (let i = 0; i <= MAX_KEYS; i++) consume(`k${i}`, 3, 600_000, i)
    expect(bucketCount()).toBe(MAX_KEYS)
  })
  it('un cubo de una hora sigue contando a los 15 minutos aunque caduquen los de 10', () => {
    for (let i = 0; i < 2; i++) consume('hora', 2, 3_600_000, 0)
    consume('diez', 2, 600_000, 0)
    for (let i = 0; i < MAX_KEYS - 1; i++) consume(`r${i}`, 2, 600_000, 15 * 60_000) // el ultimo dispara la purga
    expect(consume('hora', 2, 3_600_000, 15 * 60_000).ok).toBe(false)
  })
})
