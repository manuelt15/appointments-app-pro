// CSP con nonce por petición. El nonce lo genera el proxy; Next lo lee del
// encabezado Content-Security-Policy de la petición y lo pone en sus propios
// <script>. El script del tema, que es nuestro, lo recibe por `x-nonce`.
//
// Solo se restringe lo que se puede cerrar sin romper la app: la ejecución de
// scripts (`script-src` con nonce y `strict-dynamic`), `object-src` y
// `connect-src`. Los estilos quedan sin limitar a propósito: los componentes
// de UI (sonner, estilos de React) los inyectan en línea.
// Las páginas llevan además `frame-ancestors`, `base-uri` y `form-action`: este
// encabezado sustituye al de next.config.ts (que queda para estáticos y API), así
// que no pueden faltar aquí.

export function generateNonce(): string {
  return btoa(crypto.randomUUID())
}

export function buildCsp(nonce: string, isDev: boolean): string {
  const scriptSrc = ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"]
  // React en desarrollo usa eval para reconstruir pilas de llamadas.
  if (isDev) scriptSrc.push("'unsafe-eval'")
  const connectSrc = ["'self'"]
  // El HMR de `next dev` abre un websocket al propio origen.
  if (isDev) connectSrc.push('ws:', 'wss:')
  return [
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `script-src ${scriptSrc.join(' ')}`,
    "object-src 'none'",
    `connect-src ${connectSrc.join(' ')}`,
  ].join('; ')
}
