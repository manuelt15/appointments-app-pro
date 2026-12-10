import { randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import type { Db } from 'mongodb'
import { z } from 'zod'
import { clientPromise } from '@/lib/mongodb/client'
import { emailLookup } from './email'
import { consumePasswordAttempt, passwordOrigin } from './password-limit'

const CredentialsSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(8),
})

export type AuthorizedUser = {
  id: string
  email: string
  name?: string
  image?: string
}

const BCRYPT_HASH = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/
let dummyPasswordHash: Promise<string> | undefined
let passwordDb: Db | undefined

export async function authorizeWithPassword(credentials: unknown, headers?: Headers): Promise<AuthorizedUser | null> {
  const parsed = CredentialsSchema.safeParse(credentials)
  if (!parsed.success) return null

  const db = passwordDb ??= (await clientPromise).db()
  if (!(await consumePasswordAttempt(db, 'origin', passwordOrigin(headers)))) return null

  // La collation encuentra también las cuentas antiguas con mayúsculas. Se
  // cuenta por el identificador real, no por una variante del correo.
  const { filter, options } = emailLookup(parsed.data.email)
  const user = await db.collection('users').findOne(filter, options)
  if (user && !(await consumePasswordAttempt(db, 'account', user._id.toString()))) return null

  // El relleno mantiene el coste de la respuesta, pero jamás autentica.
  const storedHash = typeof user?.password === 'string' && BCRYPT_HASH.test(user.password)
    ? user.password : null
  // Todos los intentos admitidos comparten el coste inicial de generar el
  // relleno. Aunque una comparación con él diese true, nunca autentica.
  const fallback = await (dummyPasswordHash ??= bcrypt.hash(randomBytes(32).toString('hex'), 12))
  const valid = await bcrypt.compare(parsed.data.password, storedHash ?? fallback)
  if (!valid || !storedHash || !user || user.deletionStartedAt) return null

  return { id: user._id.toString(), email: user.email, name: user.name, image: user.image }
}
