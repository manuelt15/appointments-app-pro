/**
 * A dónde volver después de iniciar sesión.
 *
 * `callbackUrl` llega por la barra de direcciones, así que solo valen rutas
 * internas: sin esta comprobación, `/login?callbackUrl=https://otro.sitio`
 * sacaría al navegador de la aplicación justo después de teclear la contraseña.
 * `//otro.sitio` también es una URL externa para el navegador.
 */

/**
 * Origen de mentira contra el que se resuelve el candidato: si trae su propio
 * esquema o su propio host, el origen resultante no es este.
 */
const INTERNAL_ORIGIN = 'http://internal.invalid'

/**
 * Barra invertida, caracteres de control y espacios. El navegador no los
 * enseña en la barra de direcciones pero los recorta o los convierte en `/`:
 * `/\otro.sitio` acaba en `http://otro.sitio/`, y `/\t/otro.sitio` también,
 * porque el tabulador se elimina al resolver la URL.
 */
const FORBIDDEN = /[\\\u0000-\u001f\u007f\s]/

function isInternalPath(candidate: string): boolean {
  if (!candidate.startsWith('/') || candidate.startsWith('//')) return false
  if (FORBIDDEN.test(candidate)) return false

  // `%5C` y `%09` son la barra invertida y el tabulador escritos de otra forma:
  // se decodifica para juzgar lo que de verdad va a ver el navegador. Dos
  // pasadas cubren el doble escapado (`%255C`).
  let decoded = candidate
  for (let pass = 0; pass < 2; pass += 1) {
    let next: string
    try {
      next = decodeURIComponent(decoded)
    } catch {
      // Un `%` suelto no forma parte de ninguna ruta válida.
      return false
    }
    if (next === decoded) break
    decoded = next
    if (!decoded.startsWith('/') || decoded.startsWith('//') || FORBIDDEN.test(decoded)) return false
  }

  // Y, ya solo por si acaso, la ruta resuelta tiene que seguir siendo de casa.
  try {
    return new URL(candidate, INTERNAL_ORIGIN).origin === INTERNAL_ORIGIN
  } catch {
    return false
  }
}

export function safeReturnPath(value: string | null, fallback = '/home'): string {
  if (!value) return fallback
  return isInternalPath(value) ? value : fallback
}
