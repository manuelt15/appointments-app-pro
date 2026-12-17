/**
 * Vida máxima de una sesión (JWT), en segundos. Es el valor por defecto de
 * Auth.js (30 días), escrito a propósito: la lista de sesiones revocadas
 * guarda cada entrada exactamente este tiempo, y si la vida de la sesión
 * cambiara sin que cambiara la caducidad de la lista, una sesión revocada
 * volvería a valer antes de caducar. Los dos valores salen de aquí.
 *
 * Sin dependencias: lo importa `auth.config.ts`, que también carga el proxy de edge.
 */
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60

/** Tolerancia de reloj de Auth.js al decodificar un JWT (`clockTolerance: 15`). */
export const SESSION_CLOCK_TOLERANCE_SECONDS = 15

/**
 * Instante (ms) en que la sesión deja de valer sea cual sea el uso que se le
 * dé: inicio + vida máxima. Es una vida ABSOLUTA: el proxy de edge renueva la
 * cookie (`exp` deslizante) sin poder consultar la base de datos, así que
 * `exp` no sirve para acotar una sesión copiada; `authAt`, que se sella al
 * iniciar sesión y no se toca después, sí.
 */
export function sessionEndsAt(authAt: number): number {
  return authAt + SESSION_MAX_AGE_SECONDS * 1000
}

/**
 * Instante (ms) hasta el que hay que recordar una sesión revocada: el final de
 * su vida absoluta más la tolerancia de Auth.js. Pasado ese instante el
 * callback `jwt` la rechaza por edad, con o sin fila.
 */
export function revocationEndsAt(authAt: number): number {
  return sessionEndsAt(authAt) + SESSION_CLOCK_TOLERANCE_SECONDS * 1000
}

/**
 * ¿Es un token que el servidor acepta por su forma y su edad? Exige `sid`
 * (identificador propio, sellado solo al iniciar sesión) y `authAt` (inicio) y
 * que no haya pasado la vida absoluta. Un token sin alguno de los dos es
 * anterior a la revocación y no se puede cerrar: se trata como no válido y el
 * usuario vuelve a iniciar sesión una vez.
 */
export function hasLiveSession(
  token: Record<string, unknown>,
  now: number = Date.now(),
): boolean {
  return (
    typeof token.sid === 'string' &&
    token.sid.length > 0 &&
    typeof token.authAt === 'number' &&
    now <= sessionEndsAt(token.authAt)
  )
}
