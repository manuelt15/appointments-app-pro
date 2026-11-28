/**
 * A dónde volver después de iniciar sesión.
 *
 * `callbackUrl` llega por la barra de direcciones, así que solo valen rutas
 * internas: sin esta comprobación, `/login?callbackUrl=https://otro.sitio`
 * sacaría al navegador de la aplicación justo después de teclear la contraseña.
 * `//otro.sitio` también es una URL externa para el navegador.
 */
export function safeReturnPath(value: string | null, fallback = '/home'): string {
  if (!value) return fallback
  if (!value.startsWith('/') || value.startsWith('//')) return fallback
  return value
}
