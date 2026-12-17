import NextAuth, { type Session } from 'next-auth'
import Google from 'next-auth/providers/google'
import GitHub from 'next-auth/providers/github'
import { MongoDBAdapter } from '@auth/mongodb-adapter'
import { connectMongoClient } from '@/lib/mongodb/client'
import { consumePrivacyConsent, enforcePrivacyAtSignUp } from '@/lib/legal/oauth-consent'
import { jwtWithExistenceCheck, sessionWithAuthAge, hasRecentAuthentication, userStillExists, revokeSessionOnSignOut } from '@/lib/auth/session-user'
import { authConfig } from './auth.config'

const adapter = MongoDBAdapter(connectMongoClient)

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
      return adapter.createUser!(onboarding)
    },
    async linkAccount(account) {
      const previous = (await readCurrentSession())?.user
      if (!(await userStillExists(account.userId)) ||
          (previous?.id === account.userId && !hasRecentAuthentication(previous.authAt))) {
        throw new Error('A recent sign-in is required to link an account')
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
    // llevaba la cookie. Apunta SOLO esa sesión como revocada (por su `sid`)
    // hasta que habría caducado; las demás del mismo usuario siguen. Si la
    // escritura falla, Auth.js lo registra y borra igualmente la cookie del
    // navegador, pero una copia del token seguiría valiendo hasta caducar.
    signOut: revokeSessionOnSignOut,
  },
})
