import 'next-auth'

declare module 'next-auth' {
  interface Session {
    user: {
      id: string
      name?: string | null
      email?: string | null
      image?: string | null
      /** google, github or credentials. Missing on sessions started before it was recorded. */
      provider?: string
      /**
       * Cuándo se autenticó esta sesión (ms desde epoch). Falta en los tokens
       * emitidos antes de que existiera: sin sello no hay forma de probar que
       * la sesión sea reciente y el borrado de cuenta pide volver a entrar.
       */
      authAt?: number
    }
  }
}
