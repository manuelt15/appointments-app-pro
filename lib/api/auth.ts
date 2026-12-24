import { NextRequest } from 'next/server'
import { createHash } from 'crypto'
import { isValidObjectId } from 'mongoose'
import { connectDB } from '@/lib/mongodb/client'
import { ApiKey } from '@/lib/mongodb/models/ApiKey'
import { Business } from '@/lib/mongodb/models/Business'
import { auth } from '@/auth'
import { userStillExists } from '@/lib/auth/session-user'

export type AuthContext = {
  businessId: string
  userId?: string
  authType: 'session' | 'api_key'
}

const LAST_USED_THROTTLE_MS = 60 * 1000

// Una clave sin fecha no se puede contener si se filtra, asi que no autentica.
// Las claves anteriores a esta regla que no tengan expiresAt dejan de valer y
// hay que emitir una nueva; la vida por defecto de una clave nueva es de 90
// dias (ver app/api/api-keys/route.ts).

// Solo las escrituras refrescan `lastUsedAt`. Una lectura no deja rastro: el
// sello delataba cuando alguien consultaba con la clave, y ademas convertia cada
// GET en un write.
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Una clave de API solo vale mientras su negocio exista **y su dueño siga
 * existiendo**. Sin la primera comprobación, una clave cuyo negocio ya se borró
 * —el borrado de cuenta se quedó a medias, o alguien borró el documento a
 * mano— seguía autenticando contra datos que ya no están. Sin la segunda, una
 * clave que se coló entre el barrido y el borrado de la cuenta —o que nació en
 * esa ventana— sigue abriendo un negocio sin dueño.
 *
 * Un `businessId` que no es un ObjectId no puede corresponder a ningún negocio,
 * así que no hace falta preguntar.
 *
 * La validación usa la de Mongoose y no la del driver: aquí el filtro lo castea
 * Mongoose con su propio bson, y mezclar ObjectId del driver con él revienta al
 * serializar. La existencia del dueño la resuelve `userStillExists`, con el
 * driver, que es la misma consulta que revoca la sesión al borrar la cuenta.
 */
async function ownerStillExists(businessId: string): Promise<boolean> {
  if (!isValidObjectId(businessId)) return false
  const business = await Business.findOne({ _id: businessId })
    .select('ownerId')
    .lean<{ ownerId?: string }>()
  if (typeof business?.ownerId !== 'string') return false
  return userStillExists(business.ownerId)
}

export async function resolveAuth(request: NextRequest): Promise<AuthContext | null> {
  await connectDB()

  const apiKey = request.headers.get('x-api-key')
  if (apiKey) {
    const keyHash = createHash('sha256').update(apiKey).digest('hex')
    const keyRow = await ApiKey.findOne({ keyHash })
    if (!keyRow) return null
    // Sin fecha de caducidad no hay forma de contener una clave filtrada: la
    // ausencia del campo se trata como fallo, no como "no ha caducado".
    if (!keyRow.expiresAt || keyRow.expiresAt <= new Date()) return null
    if (!(await ownerStillExists(keyRow.businessId))) return null
    // lastUsedAt is bookkeeping, not security: writing it on every request
    // turned reads into writes. Only a write refreshes it, at most once a minute.
    const isWrite = !READ_METHODS.has(request.method.toUpperCase())
    const now = new Date()
    const cutoff = new Date(now.getTime() - LAST_USED_THROTTLE_MS)
    if (isWrite && (!keyRow.lastUsedAt || keyRow.lastUsedAt < cutoff)) {
      // La condición viaja con la escritura: entre peticiones simultáneas que
      // leyeron la misma marca, solo una la actualiza. Las demás autentican igual.
      await ApiKey.updateOne(
        { _id: keyRow._id, $or: [{ lastUsedAt: null }, { lastUsedAt: { $lt: cutoff } }] },
        { $set: { lastUsedAt: now } },
      )
    }
    return { businessId: keyRow.businessId, authType: 'api_key' }
  }

  const session = await auth()
  if (session?.user?.id) {
    const business = await Business.findOne({ ownerId: session.user.id })
    if (!business) return null
    return { businessId: business._id.toString(), userId: session.user.id, authType: 'session' }
  }

  return null
}
