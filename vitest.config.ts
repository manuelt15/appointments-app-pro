import path from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\/(.*)$/, replacement: path.resolve(__dirname, '.') + '/$1' },
      // `next-auth` importa `next/server` sin extensión y este Next no publica
      // `exports`, así que el resolutor de vitest no lo encuentra. Sin este
      // alias, cualquier test que importe `@/auth` (la cadena real de NextAuth)
      // no llega a ejecutarse.
      { find: /^next\/server$/, replacement: path.resolve(__dirname, 'node_modules/next/server.js') },
    ],
  },
  test: {
    environment: 'node',
    server: { deps: { inline: ['next-auth', '@auth/core'] } },
  },
})
