import NextAuth, { type Session } from 'next-auth'
import Google from 'next-auth/providers/google'
import GitHub from 'next-auth/providers/github'
import Credentials from 'next-auth/providers/credentials'
import { MongoDBAdapter } from '@auth/mongodb-adapter'
import { clientPromise } from '@/lib/mongodb/client'
import { authorizeWithPassword } from '@/lib/auth/credentials'
import { createUserEvent, enforcePrivacyAtSignUp } from '@/lib/legal/oauth-consent'
import { jwtWithExistenceCheck, sessionWithAuthAge, hasRecentAuthentication, userStillExists } from '@/lib/auth/session-user'
import { authConfig } from './auth.config'

const adapter = MongoDBAdapter(clientPromise)

async function readCurrentSession(): Promise<Session | null> {
  return auth()
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  adapter: {
    ...adapter,
    createUser(user) {
      const onboarding = { ...user, onboardingWithoutBusiness: true }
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
      const previousOAuthUser = params.user && params.account && params.account.provider !== 'credentials'
        ? (await readCurrentSession())?.user
        : undefined
      return jwtWithExistenceCheck(params, previousOAuthUser)
    },
    // Compone la sesión de auth.config.ts y añade la antigüedad de la entrada,
    // que es lo que permite pedir una sesión reciente antes de borrar la cuenta.
    session: sessionWithAuthAge,
  },
  events: {
    // OAuth creates the account outside the register form; record the consent
    // the browser carried through the short-lived cookie.
    createUser: createUserEvent,
  },
  providers: [
    Google,
    GitHub,
    Credentials({
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials, request) {
        return authorizeWithPassword(credentials, request.headers)
      },
    }),
  ],
})
