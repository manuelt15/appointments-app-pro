import { NextRequest } from 'next/server'
import { z } from 'zod'
import { auth } from '@/auth'
import { apiSuccess, apiError } from '@/lib/api/response'
import { readJson } from '@/lib/api/json'
import { isValidTimeZone } from '@/lib/datetime/timezone'
import { connectDB } from '@/lib/mongodb/client'
import { Business } from '@/lib/mongodb/models/Business'
import { linkUserToBusiness, userBusinessId } from '@/lib/account/user-record'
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
  const existing = await Business.findOne({ ownerId: session.user.id })
  if (existing) return apiError('Business already exists', 409)

  // Una cuenta huérfana (users.businessId apunta a datos cuyo negocio ya no
  // existe) no puede crear otro negocio: al hacerlo pisaría el puntero y los
  // empleados, turnos y claves del anterior quedarían sin nadie que los
  // alcance, ni siquiera el borrado de cuenta que existe para purgarlos. La
  // zona privada ya trata ese estado como terminal (solo ofrece borrar la
  // cuenta), así que aquí se corta en vez de dejar que la API lo salte.
  const orphanBusinessId = await userBusinessId(session.user.id)
  if (orphanBusinessId) {
    return apiError(
      'This account still has records from a previous business. Delete the account to clear them before creating a new one.',
      409,
      { reason: 'orphan-records' },
    )
  }

  const baseSlug = slugify(parsed.data.name)
  const count = await Business.countDocuments({ slug: new RegExp(`^${baseSlug}`) })
  const slug = count === 0 ? baseSlug : `${baseSlug}-${count}`

  const business = await Business.create({
    ownerId: session.user.id,
    name: parsed.data.name,
    timezone: parsed.data.timezone,
    slug,
  })

  // La cuenta guarda el identificador del negocio (`users.businessId`, ver
  // lib/account/user-record.ts): es lo que permite borrar empleados, turnos y
  // claves aunque el documento del negocio desaparezca antes que la cuenta.
  await linkUserToBusiness(session.user.id, business._id.toString())

  return apiSuccess(business, 201)
}
