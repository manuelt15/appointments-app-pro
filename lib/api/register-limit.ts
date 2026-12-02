/**
 * Cuota del alta anónima. Cada POST válido calcula un bcrypt de coste 12, así
 * que se cuenta por IP en memoria del proceso: los primeros MAX_FREE_ATTEMPTS
 * no cuestan nada, después cada intento espera un retardo que dobla hasta
 * MAX_DELAY_MS, y al llegar a LOCK_AFTER_ATTEMPTS la IP queda bloqueada
 * FIRST_LOCK_MS, doblando cada bloqueo siguiente hasta MAX_LOCK_MS. Sin
 * actividad durante FORGET_AFTER_MS el contador se olvida y, al expirar un
 * bloqueo, el contador de intentos vuelve a cero para no encadenar bloqueos
 * eternos desde una IP compartida.
 *
 * No hay éxito que reinicie la cuenta: un alta correcta también gasta bcrypt y
 * el atacante puede encadenar altas válidas con correos distintos.
 *
 * El estado vive en el proceso. Se pierde al reiniciar o desplegar y, si la app
 * corre en varias instancias, cada una cuenta lo suyo. Para varias hace falta
 * un almacén compartido, que es una decisión aparte.
 */

export const MAX_FREE_ATTEMPTS = 3
export const FIRST_DELAY_MS = 250
export const MAX_DELAY_MS = 2_000
export const LOCK_AFTER_ATTEMPTS = 8
export const FIRST_LOCK_MS = 60_000
export const MAX_LOCK_MS = 15 * 60_000
export const FORGET_AFTER_MS = 15 * 60_000

/** Tope de claves guardadas: un atacante no debe poder llenar la memoria. */
const MAX_ENTRIES = 5_000

type Entry = {
  attempts: number
  locks: number
  last: number
  lockedUntil: number
}

const entries = new Map<string, Entry>()

export type RegisterVerdict = { allowed: boolean; retryAfterMs: number }

/**
 * IP del cliente. Se cree la primera entrada de x-forwarded-for porque detrás
 * de un proxy que la reescribe (Vercel) es la única fiable; expuesta
 * directamente, un cliente podría inventársela.
 */
export function registerIp(headers: { get(name: string): string | null }): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwarded || headers.get('x-real-ip')?.trim() || 'sin-ip'
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** ¿Se puede intentar? Si la IP está bloqueada, cuánto queda. */
export function checkRegister(ip: string, at = Date.now()): RegisterVerdict {
  const entry = read(ip, at)
  if (entry && entry.lockedUntil > at) {
    return { allowed: false, retryAfterMs: entry.lockedUntil - at }
  }
  return { allowed: true, retryAfterMs: 0 }
}

/** Apunta el intento y devuelve lo que hay que esperar antes de responder. */
export function recordRegister(ip: string, at = Date.now()): number {
  const entry = read(ip, at) ?? { attempts: 0, locks: 0, last: at, lockedUntil: 0 }

  // Un bloqueo ya cumplido abre una ventana nueva: los intentos vuelven a
  // contar desde cero, pero el número de bloqueos se conserva para que cada
  // uno dure más que el anterior.
  if (entry.lockedUntil > 0 && entry.lockedUntil <= at) {
    entry.attempts = 0
    entry.lockedUntil = 0
  }

  entry.attempts += 1
  entry.last = at
  if (entry.attempts >= LOCK_AFTER_ATTEMPTS) {
    entry.locks += 1
    entry.lockedUntil = at + Math.min(FIRST_LOCK_MS * 2 ** (entry.locks - 1), MAX_LOCK_MS)
  }

  // Reinsertar mantiene el Map ordenado por último uso, que es lo que poda prune.
  entries.delete(ip)
  entries.set(ip, entry)
  prune(at)

  return stepDelay(entry.attempts)
}

/** Solo para tests: el estado vive en el proceso y no debe filtrarse entre casos. */
export function resetRegisterLimit(): void {
  entries.clear()
}

function stepDelay(attempts: number): number {
  const step = attempts - MAX_FREE_ATTEMPTS - 1
  if (step < 0) return 0
  return Math.min(FIRST_DELAY_MS * 2 ** step, MAX_DELAY_MS)
}

/** Devuelve la entrada viva, o nada si lleva FORGET_AFTER_MS sin usarse. */
function read(ip: string, at: number): Entry | undefined {
  const entry = entries.get(ip)
  if (!entry) return undefined
  if (at - entry.last > FORGET_AFTER_MS) {
    entries.delete(ip)
    return undefined
  }
  return entry
}

function prune(at: number): void {
  if (entries.size <= MAX_ENTRIES) return
  for (const [ip, entry] of entries) {
    if (entry.lockedUntil <= at && at - entry.last > FORGET_AFTER_MS) entries.delete(ip)
  }
  for (const ip of entries.keys()) {
    if (entries.size <= MAX_ENTRIES) break
    entries.delete(ip)
  }
}
