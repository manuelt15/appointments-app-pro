import { ObjectId } from 'mongodb'
import { clientPromise } from '@/lib/mongodb/client'
import { Business } from '@/lib/mongodb/models/Business'
import { Employee } from '@/lib/mongodb/models/Employee'
import { Shift } from '@/lib/mongodb/models/Shift'
import { ApiKey } from '@/lib/mongodb/models/ApiKey'
import { SchedulingLock } from '@/lib/mongodb/models/SchedulingLock'
import { accountId } from './user-record'

/**
 * La supresión de una cuenta, en el orden que la hace segura y reintentable.
 *
 * Primero se **marca** la cuenta (`users.deletionStartedAt`): la sesión y las
 * claves de API tratan una cuenta marcada como si no existiera
 * (`lib/auth/session-user.ts`), así que el acceso se corta al instante sin
 * borrar la identidad. La fila del usuario se borra la última, cuando ya no
 * queda nada colgando; si el proceso muere entre medias, la marca sigue ahí y
 * `finishPendingDeletions()` puede terminar el trabajo.
 *
 * El orden importa: si la identidad se borrara al principio, una muerte a mitad
 * dejaría datos personales sin nadie que pudiera reintentar (toda petición da
 * 401) y sin forma de saber que la supresión quedó a medias.
 */

export type DeletionCounts = {
  employees: number
  shifts: number
  apiKeys: number
}

/** Lo que la limpieza necesita de una fila de `users` (escrita por el adaptador). */
interface UserRow {
  _id: ObjectId | string
  businessId?: string
  deletionStartedAt?: Date
}

export interface PurgeTarget {
  userId: string
  /** El negocio del que cuelgan los datos, ya resuelto por quien llama. */
  businessId: string
  /**
   * El `_id` del documento del negocio, cuando todavía existe. La huérfana no
   * lo tiene: sus datos cuelgan de `users.businessId`, pero no hay ficha que
   * borrar.
   */
  businessObjectId?: ObjectId
}

// El candado de planificación se guarda como `businessId:employeeId`, así que se
// borra por prefijo y nunca por un `businessId` que empiece igual.
function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function lockFilter(businessId: string) {
  return { key: new RegExp(`^${escapeRegExp(businessId)}:`) }
}

/**
 * Marca la cuenta en supresión. Es la primera escritura del borrado y lo que
 * corta el acceso: `userStillExists` deja de reconocerla en cuanto la marca
 * está escrita. No pisa una marca anterior: la hora que se guarda es la del
 * primer intento, no la del último reintento.
 */
export async function markDeletionStarted(userId: string): Promise<void> {
  const client = await clientPromise
  await client
    .db()
    .collection<UserRow>('users')
    .updateOne(
      { _id: accountId(userId), deletionStartedAt: { $exists: false } },
      { $set: { deletionStartedAt: new Date() } },
    )
}

/**
 * Borra las cuentas de proveedor, las sesiones y, al final, la identidad
 * (`users`). Idempotente: repetirlo no encuentra nada.
 */
export async function deleteAccountIdentity(userId: string): Promise<void> {
  const db = (await clientPromise).db()
  const id = accountId(userId)
  await db.collection('accounts').deleteMany({ userId: id })
  await db.collection('sessions').deleteMany({ userId: id })
  await db.collection<UserRow>('users').deleteOne({ _id: id })
}

/**
 * Barrido completo de un negocio y su cuenta, con la identidad al final.
 *
 * Dos barridos de claves y candados: el segundo, después de borrar la identidad,
 * alcanza una clave que se colara en un `POST /api/api-keys` ya autorizado
 * mientras se limpiaba. Idempotente: repetirlo solo devuelve ceros.
 */
export async function purgeAccountRecords(target: PurgeTarget): Promise<DeletionCounts> {
  const { userId, businessId, businessObjectId } = target
  const counts: DeletionCounts = { employees: 0, shifts: 0, apiKeys: 0 }

  // Las vías de acceso van antes que los datos y que la identidad.
  counts.apiKeys = (await ApiKey.deleteMany({ businessId })).deletedCount
  await SchedulingLock.deleteMany(lockFilter(businessId))

  counts.shifts = (await Shift.deleteMany({ businessId })).deletedCount
  counts.employees = (await Employee.deleteMany({ businessId })).deletedCount
  if (businessObjectId) {
    await Business.deleteOne({ _id: businessObjectId, ownerId: userId })
  }

  await deleteAccountIdentity(userId)

  counts.apiKeys += (await ApiKey.deleteMany({ businessId })).deletedCount
  await SchedulingLock.deleteMany(lockFilter(businessId))

  return counts
}
