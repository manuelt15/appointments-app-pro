import { getToken } from 'next-auth/jwt'

/**
 * El JWT de la cookie de sesión, decodificado con el secreto del servidor, o
 * `null`. Compartido por `POST /api/session/logout` y por el callback `jwt` de
 * auth.ts (para distinguir un vínculo OAuth de un inicio de sesión real).
 *
 * Solo la cookie: nunca un `Authorization: Bearer` que la librería también
 * aceptaría. Se prueba el nombre seguro (`__Secure-`, producción en https) y el
 * normal, sin adivinar el esquema detrás de un proxy. No valida revocación ni
 * caducidad: eso lo hace `auth()`.
 */
export async function readSessionToken(cookieHeader: string) {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET
  const req = { headers: new Headers({ cookie: cookieHeader }) }
  for (const secureCookie of [true, false]) {
    const token = await getToken({ req, secret, secureCookie })
    if (token) return token
  }
  return null
}
