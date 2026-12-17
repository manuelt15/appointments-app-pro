import NextAuth, { type Session } from 'next-auth'
import Google from 'next-auth/providers/google'
import GitHub from 'next-auth/providers/github'
import { MongoDBAdapter } from '@auth/mongodb-adapter'
import { connectMongoClient } from '@/lib/mongodb/client'
import { consumePrivacyConsent, enforcePrivacyAtSignUp } from '@/lib/legal/oauth-consent'
import { jwtWithExistenceCheck, sessionWithAuthAge, hasRecentAuthentication, userStillExists } from '@/lib/auth/session-user'
import { revokeSessionOnSignOut } from '@/lib/auth/revoked-sessions'
import { authConfig } from './auth.config'

const adapter = MongoDBAdapter(connectMongoClient)

// Cuentas que `createUser` acaba de crear en ESTA petición. Auth.js llama a
// `createUser` y enseguida a `linkAccount` para el alta inicial con proveedor, y
// es la única vinculación que puede hacerse sin una sesión previa. Cualquier
// otra vinculación es un cambio de credenciales de una cuenta existente y exige
// una sesión viva (no revocada ni caducada) del mismo usuario y entrada reciente.
// El permiso se gasta al usarse y caduca en un minuto.
const FRESH_USER_TTL_MS = 60 * 1000
const freshUsers = new Map<string, number>()

function consumeFreshUser(userId: string): boolean {
  const createdAt = freshUsers.get(userId)
  freshUsers.delete(userId)
  return createdAt !== undefined && Date.now() - createdAt <= FRESH_USER_TTL_MS
}

async function readCurrentSession(): Promise<Session | null> {
  return auth()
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
      freshUsers.set(created.id, Date.now())
      return created
    },
    async linkAccount(account) {
      if (!(await userStillExists(account.userId))) {
        throw new Error('A recent sign-in is required to link an account')
      }
      if (!consumeFreshUser(account.userId)) {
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
      const previousOAuthUser = params.user && params.account ? (await readCurrentSession())?.user : undefined
      return jwtWithExistenceCheck(params, previousOAuthUser)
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
