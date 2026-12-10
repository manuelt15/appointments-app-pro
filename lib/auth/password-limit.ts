import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { MongoServerError, type Db } from 'mongodb'

const WINDOW_MS = 15 * 60 * 1000
const LIMITS = { origin: 40, account: 10 } as const
const expiryIndexes = new WeakMap<Db, Promise<string>>()

export function passwordOrigin(headers?: Headers): string {
  // Vercel sobrescribe esta cabecera de ingreso. Sin un proxy de confianza,
  // no se cree la IP declarada por el cliente: se usa una cuota compartida.
  const ip = process.env.VERCEL === '1' ? headers?.get('x-vercel-forwarded-for')?.trim() : undefined
  return ip && isIP(ip) ? ip : 'unknown'
}

export async function consumePasswordAttempt(db: Db, scope: keyof typeof LIMITS, value: string): Promise<boolean> {
  const buckets = db.collection<{ _id: string; attempts: number; expiresAt: Date }>('password_attempts')
  let index = expiryIndexes.get(db)
  if (!index) {
    index = buckets.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch((error) => {
      expiryIndexes.delete(db)
      throw error
    })
    expiryIndexes.set(db, index)
  }
  await index

  const _id = `${scope}:${createHash('sha256').update(value).digest('hex')}`
  const limit = LIMITS[scope]
  const active = { $gt: ['$expiresAt', '$$NOW'] }
  const update = [{ $set: {
    attempts: { $cond: [active, { $min: [{ $add: ['$attempts', 1] }, limit + 1] }, 1] },
    expiresAt: { $cond: [active, '$expiresAt', { $add: ['$$NOW', WINDOW_MS] }] },
  } }]
  const reserve = () => buckets.findOneAndUpdate({ _id }, update, { upsert: true, returnDocument: 'after' })
  try {
    const bucket = await reserve()
    return !!bucket && bucket.attempts <= limit
  } catch (error) {
    // Dos upserts del primer intento pueden coincidir sobre el mismo _id.
    if (!(error instanceof MongoServerError) || error.code !== 11000) throw error
    const bucket = await reserve()
    return !!bucket && bucket.attempts <= limit
  }
}
