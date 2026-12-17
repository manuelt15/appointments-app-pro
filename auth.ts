import NextAuth, { type Session } from 'next-auth'
import Google from 'next-auth/providers/google'
import GitHub from 'next-auth/providers/github'
import { MongoDBAdapter } from '@auth/mongodb-adapter'
import { connectMongoClient } from '@/lib/mongodb/client'
import { consumePrivacyConsent, enforcePrivacyAtSignUp } from '@/lib/legal/oauth-consent'
import { jwtWithExistenceCheck, sessionWithAuthAge, hasRecentAuthentication, userStillExists } from '@/lib/auth/session-user'
import { revokeSessionOnSignOut } from '@/lib/auth/revoked-sessions'
import { markFreshSignup, consumeFreshSignup } from '@/lib/auth/fresh-signups'
import { resolveSessionCookie, sessionCookieIsSecure } from '@/lib/auth/session-cookie'
import { privacyOAuthAttempt } from '@/lib/legal/privacy-consent'
import { cookies, headers } from 'next/headers'
import { authConfig } from './auth.config'

const adapter = MongoDBAdapter(connectMongoClient)

// Alta inicial con proveedor: Auth.js llama a `createUser` y enseguida a
// `linkAccount`, y es la única vinculación que puede hacerse sin una sesión
// viva previa. La marca va ligada al intento OAuth (usuario + proveedor +
// `state` de `privacyOAuthAttempt`, que fija la ruta de callback), es de un
// solo uso, caduca y se purga (lib/auth/fresh-signups.ts). `createUser` no
// recibe el `providerAccountId`, así que no entra en la clave. Cualquier otra
// vinculación es un cambio de credenciales de una cuenta existente y exige una
// sesión viva (no revocada ni caducada) del mismo usuario y entrada reciente.
function signupAttempt(userId: string, provider?: string) {
  const attempt = privacyOAuthAttempt.getStore()
  if (!attempt || (provider !== undefined && provider !== attempt.provider)) return null
  return { userId, provider: attempt.provider, state: attempt.state }
}

async function readCurrentSession(): Promise<Session | null> {
  return auth()
}

// El contexto de un retorno OAuth para el callback `jwt`. Auth.js no distingue un
// vínculo de un login en los parámetros del callback (ver session-user.ts); lo
// que sí lo marca es la cookie de la petición. Se elige y valida con la MISMA
// función que el logout (lib/auth/session-cookie.ts): nombre de cookie según la
// regla de Auth.js, una decodificación, y el `sid` que se conserva es el de ESE
// token validado (no el de otra lectura).
//   - `isLink`: la cookie elegida decodifica a un usuario que existe.
//   - `previous`: ese token, validado (forma, vida, no revocado, usuario existe).
async function readOAuthContext(): Promise<{
  isLink: boolean
  previous?: { id: string; authAt?: number; sid?: string }
}> {
  const secure = sessionCookieIsSecure({
    envUrl: process.env.AUTH_URL ?? process.env.NEXTAUTH_URL,
    forwardedProto: (await headers()).get('x-forwarded-proto'),
    // Fuera de un Request no hay URL: sin cabecera ni AUTH_URL, https en
    // producción (Vercel siempre fija la cabecera) y http en desarrollo local.
    fallbackProtocol: process.env.NODE_ENV === 'production' ? 'https:' : 'http:',
  })
  const resolved = await resolveSessionCookie((await cookies()).toString(), secure)
  if (!resolved) return { isLink: false }
  const { valid } = resolved
  return {
    isLink: resolved.isLink,
    previous: valid ? { id: valid.userId, authAt: valid.authAt, sid: valid.sid } : undefined,
  }
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  adapter: {
    ...adapter,
    async createUser(user) {
      const consent = await consumePrivacyConsent()
      if (!consent) throw new Error('Current privacy acceptance is required to create an OAuth account')
      const onboarding = { ...user, ...consent, onboardingWithoutBusiness: true }
      const created = await adapter.createUser!(onboarding)
      const attempt = signupAttempt(created.id)
      if (attempt) markFreshSignup(attempt)
      return created
    },
    async linkAccount(account) {
      if (!(await userStillExists(account.userId))) {
        throw new Error('A recent sign-in is required to link an account')
      }
      const attempt = signupAttempt(account.userId, account.provider)
      if (!(attempt && consumeFreshSignup(attempt))) {
        // Vinculación a una cuenta que ya existía. Auth.js decide el vínculo con
        // el JWT de la cookie decodificado directamente, sin pasar por el
        // callback `jwt`: aquí se vuelve a pasar por `auth()`, que sí lo hace, y
        // una cookie revocada, caducada o sin `sid` da `null` y NO vale. Antes
        // un `null` permitía vincular.
        const previous = (await readCurrentSession())?.user
        if (previous?.id !== account.userId || !hasRecentAuthentication(previous.authAt)) {
          throw new Error('A recent sign-in is required to link an account')
        }
      }
      return (await adapter.linkAccount!(account)) ?? null
    },
  },
  callbacks: {
    ...authConfig.callbacks,
    // Blocks the sign-up of a new OAuth account until the notice is accepted,
    // without touching existing accounts. Needs the database, so it cannot live
    // in auth.config.ts, which the edge proxy also loads.
    signIn: enforcePrivacyAtSignUp,
    // Replaces the jwt callback from auth.config.ts (the one the edge proxy keeps
    // using, database-free): the session is a JWT, so deleting the account has to
    // invalidate any token already issued by checking the user still exists here,
    // where the database is available. Returning null leaves auth() without a
    // session, every route that requires one answers 401 and (main)/layout.tsx
    // sends the browser to the login page. See lib/auth/session-user.ts.
    async jwt(params) {
      const { isLink, previous } = params.user && params.account
        ? await readOAuthContext()
        : { isLink: false, previous: undefined }
      return jwtWithExistenceCheck(params, previous, isLink)
    },
    // Compone la sesión de auth.config.ts y añade la antigüedad de la entrada,
    // que es lo que permite pedir una sesión reciente antes de borrar la cuenta.
    session: sessionWithAuthAge,
  },
  providers: [
    Google({ checks: ['pkce', 'state'] }),
    GitHub({ checks: ['pkce', 'state'] }),
  ],
  events: {
    // Auth.js lo emite en el servidor al cerrar sesión, con el token que
    // llevaba la cookie. Es la SEGUNDA red: el cierre que ve el usuario sale de
    // `POST /api/session/logout`, que responde error si no puede escribir.
    // Aquí Auth.js captura y registra un fallo y borra la cookie igualmente.
    signOut: revokeSessionOnSignOut,
  },
})
