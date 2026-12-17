// Marca de «alta inicial» de una cuenta OAuth, ligada al intento.
//
// Auth.js llama a `createUser` y enseguida a `linkAccount` para el alta nueva
// con proveedor, y esa es la única vinculación que puede hacerse sin una sesión
// viva previa (auth.ts). La marca se escribe en `createUser` y la consume
// `linkAccount`; para no valer más que para ESE intento:
//   - la clave lleva usuario + proveedor + `state` del intento OAuth (el que la
//     ruta de callback fija en `privacyOAuthAttempt`), y `linkAccount` solo la
//     consume si los tres coinciden;
//   - es de un solo uso y caduca a los 60 s;
//   - al insertar se purgan las caducadas y hay un tope de tamaño, así que un
//     alta interrumpida (createUser sin linkAccount) no deja basura que crezca.
export const FRESH_SIGNUP_TTL_MS = 60 * 1000
export const FRESH_SIGNUP_MAX = 200

export interface SignupAttempt {
  userId: string
  provider: string
  state: string
}

// Un Map conserva el orden de inserción: la primera clave es la más antigua.
const fresh = new Map<string, number>()

const keyOf = ({ userId, provider, state }: SignupAttempt) => JSON.stringify([userId, provider, state])

function purge(now: number): void {
  for (const [key, markedAt] of fresh) {
    if (now - markedAt > FRESH_SIGNUP_TTL_MS) fresh.delete(key)
  }
}

export function markFreshSignup(attempt: SignupAttempt): void {
  const now = Date.now()
  purge(now)
  fresh.delete(keyOf(attempt))
  while (fresh.size >= FRESH_SIGNUP_MAX) {
    const oldest = fresh.keys().next().value
    if (oldest === undefined) break
    fresh.delete(oldest)
  }
  fresh.set(keyOf(attempt), now)
}

export function consumeFreshSignup(attempt: SignupAttempt): boolean {
  const key = keyOf(attempt)
  const markedAt = fresh.get(key)
  if (markedAt === undefined) return false
  fresh.delete(key)
  return Date.now() - markedAt <= FRESH_SIGNUP_TTL_MS
}

/** Solo para pruebas: cuántas marcas siguen guardadas. */
export function freshSignupCount(): number {
  return fresh.size
}
