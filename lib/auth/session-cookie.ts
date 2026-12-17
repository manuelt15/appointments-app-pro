import { getToken } from 'next-auth/jwt'
import { userStillExists } from '@/lib/auth/session-user'
import { isSessionRevoked } from '@/lib/auth/revoked-sessions'
import { hasLiveSession } from '@/lib/auth/session-lifetime'

/**
 * Selección y validación ÚNICAS de la cookie de sesión de Auth.js, usadas por el
 * vínculo OAuth (`readOAuthContext` en auth.ts) y por `POST /api/session/logout`.
 * Así ambos hablan de la misma cookie que la librería y del mismo `sid`.
 */

export interface ValidSession {
  sid: string
  authAt: number
  userId: string
}

export interface ResolvedSessionCookie {
  /**
   * La decisión de la librería: la petición traía una cookie que decodifica y
   * cuyo `sub` es un usuario que existe (`@auth/core/lib/actions/callback/
   * handle-login.js:34–40`), así que el retorno OAuth es un vínculo.
   */
  isLink: boolean
  /** Ese MISMO token, validado: forma, vida, no revocado, usuario existente. */
  valid: ValidSession | null
}

/**
 * ¿Lleva la cookie de sesión el prefijo `__Secure-`? Misma regla que Auth.js:
 * `cookies: defaultCookies(config.useSecureCookies ?? url.protocol === "https:")`
 * (`@auth/core/lib/init.js:69`), con `url` construida por `createActionURL`
 * (`lib/utils/env.js`): `AUTH_URL`/`NEXTAUTH_URL` si existen; si no,
 * `X-Forwarded-Proto` y, a falta de cabecera, el protocolo de la petición.
 * `useSecureCookies` no está configurado en este proyecto.
 */
export function sessionCookieIsSecure(input: {
  envUrl?: string
  forwardedProto?: string | null
  fallbackProtocol: string
}): boolean {
  let protocol = input.forwardedProto || input.fallbackProtocol
  if (input.envUrl) {
    try {
      protocol = new URL(input.envUrl).protocol
    } catch {
      // Igual que Auth.js: una URL de entorno inválida no manda.
    }
  }
  return (protocol.endsWith(':') ? protocol : `${protocol}:`) === 'https:'
}

/**
 * Elige el nombre de cookie UNA vez (sin probar «la otra»), la decodifica UNA
 * vez con el secreto del servidor y valida ESE token. `null` si no hay cookie
 * decodificable con ese nombre. Solo la cookie: nunca `Authorization: Bearer`.
 */
export async function resolveSessionCookie(
  cookieHeader: string,
  secure: boolean,
): Promise<ResolvedSessionCookie | null> {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET
  const req = { headers: new Headers({ cookie: cookieHeader }) }
  const token = await getToken({ req, secret, secureCookie: secure })
  if (!token) return null

  const sub = typeof token.sub === 'string' ? token.sub : undefined
  const isLink = sub !== undefined && (await userStillExists(sub))
  if (!isLink) return { isLink, valid: null }

  const { sid, authAt, id } = token as { sid?: unknown; authAt?: unknown; id?: unknown }
  if (id !== sub || typeof sid !== 'string' || typeof authAt !== 'number') return { isLink, valid: null }
  if (!hasLiveSession({ sid, authAt })) return { isLink, valid: null }
  if (await isSessionRevoked(sid)) return { isLink, valid: null }
  return { isLink, valid: { sid, authAt, userId: sub } }
}
