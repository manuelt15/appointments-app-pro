import { NextRequest } from 'next/server'
import { z } from 'zod'
import { Types, type ClientSession } from 'mongoose'
import { auth } from '@/auth'
import { apiSuccess, apiError } from '@/lib/api/response'
import { readJson } from '@/lib/api/json'
import { isValidTimeZone } from '@/lib/datetime/timezone'
import { connectDB } from '@/lib/mongodb/client'
import { Business } from '@/lib/mongodb/models/Business'
import { slugify } from '@/lib/utils'

const CreateSchema = z.object({
  name: z.string().min(1).max(120, 'Name is too long'),
  timezone: z.string().refine(isValidTimeZone, 'Invalid IANA timezone').default('Europe/Madrid'),
})

export async function POST(request: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return apiError('Unauthorized', 401)

  const json = await readJson(request)
  if (!json.ok) return apiError('Invalid JSON body', 400)
  const parsed = CreateSchema.safeParse(json.body)
  if (!parsed.success) return apiError('Validation error', 400, parsed.error.flatten())

  await connectDB()
  const ownerId = session.user.id
  if (!Types.ObjectId.isValid(ownerId)) return apiError('Unauthorized', 401)
  const _id = new Types.ObjectId(ownerId)
  return Business.db.transaction(async (mongoSession: ClientSession) => {
    const existing = await Business.findOne({ ownerId }).session(mongoSession)
    if (existing) return apiSuccess(existing)

    const users = Business.db.collection('users')
    const businessId = new Types.ObjectId()
    // La fila del dueño es la reserva exclusiva. Al competir, Mongo reintenta
    // la transacción y el perdedor lee el negocio ya confirmado. Tampoco se
    // publica una ficha sin puntero si falla la escritura o gana el borrado.
    const reserved = await users.updateOne(
      { _id, businessId: { $exists: false }, deletionStartedAt: { $exists: false } },
      { $set: { businessId: businessId.toHexString() }, $unset: { onboardingWithoutBusiness: '' } },
      { session: mongoSession },
    )
    if (!reserved.matchedCount) {
      const active = await users.findOne({ _id, deletionStartedAt: { $exists: false } }, { session: mongoSession })
      if (!active) return apiError('Unauthorized', 401)
      return apiError(
        'This account still has records from a previous business. Delete the account to clear them before creating a new one.',
        409,
        { reason: 'orphan-records' },
      )
    }

    const baseSlug = slugify(parsed.data.name)
    const count = await Business.countDocuments({ slug: new RegExp(`^${baseSlug}`) }).session(mongoSession)
    const slug = count === 0 ? baseSlug : `${baseSlug}-${count}`
    const [business] = await Business.create([{
      _id: businessId,
      ownerId,
      name: parsed.data.name,
      timezone: parsed.data.timezone,
      slug,
    }], { session: mongoSession })

    return apiSuccess(business, 201)
  })
}
