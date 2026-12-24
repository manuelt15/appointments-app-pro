import { ObjectId } from 'mongodb'
import { clientPromise } from '@/lib/mongodb/client'
import { Business } from '@/lib/mongodb/models/Business'
import { Employee } from '@/lib/mongodb/models/Employee'
import { Shift } from '@/lib/mongodb/models/Shift'
import { ApiKey } from '@/lib/mongodb/models/ApiKey'
import { SchedulingLock } from '@/lib/mongodb/models/SchedulingLock'
import { hasCurrentReference, SHIFT_RECORDS_COLLECTION } from '@/lib/legal/shift-records'
import { retentionCutoff } from '@/lib/legal/retention'
import { accountId, type UserAccountState } from './user-record'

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

/**
 * La consulta con la que revisar a mano las cuentas que la limpieza no puede
 * cerrar porque su `businessId` apunta a un negocio que no consta como del
 * dueño.
 *
 * Va en los warnings —y en el comentario de `app/api/cron/retention/route.ts`—
 * para que revisarlas sea una consulta concreta y no depender de leer logs a
 * mano.
 */
export const PENDING_DELETIONS_QUERY =
  'db.users.find({ deletionStartedAt: { $exists: true } }, { businessId: 1, deletionStartedAt: 1 })'

/**
 * De quién es el negocio al que apunta un `businessId`.
 */
export type BusinessClaim =
  /** La ficha ya no existe: es la huérfana legítima (se borró a mano o a medias). */
  | { status: 'missing' }
  /** Existe y su `ownerId` es el de la cuenta. */
  | { status: 'owned' }
  /** Existe y es de otra cuenta: no se toca ni una fila. */
  | { status: 'foreign'; ownerId: string }

/**
 * Un `users.businessId` ausente, `null` o `''` es «sin puntero»: el backfill
 * histórico reconoce las tres formas igual y aquí se normalizan a `null` para
 * que ruta, marca y recuperador decidan lo mismo.
 */
export function businessPointer(value: string | null | undefined): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/**
 * Comprueba de quién es un negocio antes de borrar nada con su identificador.
 *
 * `users.businessId` es una copia denormalizada y puede estar mal o apuntar al
 * negocio de otra persona: seguirla a ciegas borraría empleados, turnos, claves
 * y candados ajenos. Solo se limpia un negocio que consta como del dueño; que
 * la ficha no exista es la huérfana legítima, cuyos datos sí son de la cuenta.
 */
export async function businessClaim(userId: string, businessId: string): Promise<BusinessClaim> {
  if (!ObjectId.isValid(businessId)) return { status: 'missing' }
  // El identificador va como cadena: Mongoose lo convierte con su propia copia
  // de bson, que no es la del driver (pasarle un `ObjectId` del driver revienta
  // con «Unsupported BSON version»).
  const business = await Business.findOne({ _id: businessId }).lean<{ ownerId?: string }>()
  if (!business) return { status: 'missing' }
  if (business.ownerId !== userId) return { status: 'foreign', ownerId: String(business.ownerId) }
  return { status: 'owned' }
}

/** Lo que la limpieza necesita de una fila de `users` (escrita por el adaptador). */
interface UserRow {
  _id: ObjectId | string
  businessId?: string
  deletionStartedAt?: Date
}

export interface PurgeTarget {
  userId: string
  /** El negocio resuelto, o null solo para un alta marcada que nunca lo tuvo. */
  businessId: string | null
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
export async function markDeletionStarted(userId: string, guard?: { businessId: string | null }): Promise<boolean> {
  const client = await clientPromise
  const pointer = guard ? businessPointer(guard.businessId) : null
  const filter: Record<string, unknown> = {
    _id: accountId(userId),
    deletionStartedAt: { $exists: false },
  }
  if (guard) {
    // Ausente, `null` y `''` cuentan como sin puntero: el mismo valor que
    // normaliza `businessPointer` se traduce al filtro que los abarca.
    filter.businessId = pointer === null ? { $in: [null, ''] } : pointer
  }
  const result = await client.db().collection<UserAccountState>('users').updateOne(
    filter,
    { $set: { deletionStartedAt: new Date() } },
  )
  return result.matchedCount === 1
}

/**
 * Borra las cuentas de proveedor y las sesiones de la cuenta: las vías de acceso
 * que el adaptador guarda fuera de `users`. No toca la identidad, que es lo que
 * mantiene viva la marca de supresión.
 */
export async function deleteAccessGrants(userId: string): Promise<void> {
  const db = (await clientPromise).db()
  const id = accountId(userId)
  await db.collection('accounts').deleteMany({ userId: id })
  await db.collection('sessions').deleteMany({ userId: id })
}

/**
 * Borra la fila de la identidad (`users`). Es el último paso absoluto del
 * barrido: mientras exista, la marca (`deletionStartedAt`) deja que
 * `finishPendingDeletions()` retome lo que quedara a medias; borrarla antes
 * dejaría trabajo pendiente sin nadie que lo reintentara.
 */
export async function deleteUserRow(userId: string): Promise<void> {
  const db = (await clientPromise).db()
  await db.collection<UserRow>('users').deleteOne({ _id: accountId(userId) })
}

/**
 * Barrido completo de un negocio y su cuenta, con la identidad al final de todo.
 *
 * Dos barridos de claves, candados y empleados: el segundo, justo antes de
 * borrar la identidad, alcanza una clave o un empleado que se colaran en un
 * `POST /api/api-keys` o `POST /api/employees` ya autorizados mientras se
 * limpiaba. La fila de `users` se borra después de ese segundo barrido: si
 * falla, la cuenta sigue marcada y la tarea programada puede terminar el
 * trabajo en la pasada siguiente.
 * Idempotente: repetirlo solo devuelve ceros.
 */
export async function purgeAccountRecords(target: PurgeTarget): Promise<DeletionCounts> {
  const { userId, businessId, businessObjectId } = target
  const counts: DeletionCounts = { employees: 0, shifts: 0, apiKeys: 0 }

  if (businessId === null) {
    await deleteAccessGrants(userId)
    await deleteUserRow(userId)
    return counts
  }

  // Las vías de acceso van antes que los datos y que la identidad.
  counts.apiKeys = (await ApiKey.deleteMany({ businessId })).deletedCount
  await SchedulingLock.deleteMany(lockFilter(businessId))

  counts.shifts = (await Shift.deleteMany({ businessId })).deletedCount
  // El registro de jornada vive fuera del turno a propósito (sobrevive al turno
  // para cumplir el plazo de conservación), así que se borra aquí a mano: el
  // aviso promete que al borrar la cuenta no queda copia de nada.
  const db = (await clientPromise).db()
  await db.collection(SHIFT_RECORDS_COLLECTION).deleteMany({ businessId })
  counts.employees = (await Employee.deleteMany({ businessId })).deletedCount
  if (businessObjectId) {
    await Business.deleteOne({ _id: businessObjectId, ownerId: userId })
  }

  // Con la marca puesta estas sesiones ya no valen, pero se van antes del
  // segundo barrido para no dejar acceso vivo si el proceso muere aquí.
  await deleteAccessGrants(userId)

  counts.apiKeys += (await ApiKey.deleteMany({ businessId })).deletedCount
  await SchedulingLock.deleteMany(lockFilter(businessId))
  // Un alta de empleado ya autorizada puede colarse entre el primer barrido y
  // el borrado de la identidad: se repite para no dejar la ficha huérfana.
  counts.employees += (await Employee.deleteMany({ businessId })).deletedCount

  // La identidad, la última. Hasta aquí la marca es lo que permite reintentar.
  await deleteUserRow(userId)

  return counts
}

export type PendingDeletionRun = {
  /** Cuentas cuya supresión ha quedado terminada en esta pasada. */
  completed: string[]
  /** Cuentas que siguen marcadas porque no se han podido terminar. */
  pending: string[]
}

/**
 * Termina las supresiones que quedaron a medias.
 *
 * Busca las cuentas marcadas (`users.deletionStartedAt`) y repite el barrido
 * completo: claves, candados, turnos, empleados, negocio y, al final, la
 * identidad. La llama el cron de retención (ver `app/api/cron/retention`).
 *
 * Idempotente: una cuenta ya cerrada no está marcada y no se vuelve a tocar;
 * repetir el barrido sobre una a medias solo encuentra lo que falte.
 *
 * Sin `businessId`, no hay nada colgando que seguir: se eliminan los accesos y
 * la identidad (decisión de Manuel del 17/12: nunca se borró un negocio dejando
 * viva la cuenta del dueño). Lo mismo si falla un paso: la cuenta queda marcada
 * y se declara en `pending`.
 */
export async function finishPendingDeletions(): Promise<PendingDeletionRun> {
  const db = (await clientPromise).db()
  const users = await db
    .collection<UserAccountState>('users')
    .find({ deletionStartedAt: { $exists: true } }, {
      projection: { _id: 1, businessId: 1, onboardingWithoutBusiness: 1 },
    })
    .toArray()

  const completed: string[] = []
  const pending: string[] = []

  for (const user of users) {
    const userId = user._id.toString()

    // El negocio puede seguir existiendo aunque `users.businessId` falte: las
    // cuentas anteriores a ese campo se resuelven por dueño.
    const business = await Business.findOne({ ownerId: userId })
      .select('_id')
      .lean<{ _id: ObjectId }>()
    const businessId = business?._id.toString() ?? businessPointer(user.businessId)

    // Decisión de Manuel (17/12): nunca se borró un negocio dejando viva la
    // cuenta del dueño, así que una cuenta sin negocio por dueño ni puntero
    // (ausente, null o '') se borra del todo: accesos e identidad.
    // El negocio resuelto por dueño es suyo por construcción. El que sale de
    // `users.businessId` es una copia: puede apuntar al negocio de otra cuenta
    // (o a una ficha que no es de nadie) y borrar sus datos sería destruir el
    // negocio de un tercero. Se comprueba antes de tocar nada.
    const claim = !business && businessId ? await businessClaim(userId, businessId) : { status: 'owned' as const }
    if (claim.status === 'foreign') {
      pending.push(userId)
      console.warn(
        `[account-deletion] ${userId}: no se toca el negocio ${businessId}, que es de la cuenta ${claim.ownerId}; la cuenta sigue marcada, pendiente de revisión. Pendientes: ${PENDING_DELETIONS_QUERY}`,
      )
      continue
    }

    try {
      await purgeAccountRecords({ userId, businessId, businessObjectId: business?._id })
      completed.push(userId)
      console.log(`[account-deletion] ${userId}: supresión completada (negocio ${businessId})`)
    } catch (failure) {
      pending.push(userId)
      const message = failure instanceof Error ? failure.message : String(failure)
      console.error(`[account-deletion] ${userId}: sigue marcada, no se ha podido completar (${message})`)
    }
  }

  return { completed, pending }
}

const ORPHAN_EMPLOYEE_AGE_MS = 15 * 60 * 1000
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i

export type OrphanEmployeeRun =
  | {
      mode: 'simulacion'
      wouldDelete: number
      wouldDeleteByClass: { negocioInexistente: number; sinPuntero: number }
      review: { atypical: number; missingDate: number }
    }
  | {
      mode: 'aplicar'
      deleted: number
      deletedByClass: { negocioInexistente: number; sinPuntero: number }
      review: { atypical: number; missingDate: number }
    }

type PointerClass =
  | { kind: 'none' }
  | { kind: 'atypical' }
  | { kind: 'canonical'; id: string }

/**
 * Normaliza un `businessId` BSON a cadena canónica: un ObjectId o una cadena
 * de 24 hex (sin distinguir mayúsculas) apuntan al mismo negocio. Ausente,
 * `null` o `''` son «sin puntero»; cualquier otro formato o tipo es atípico.
 */
function classifyBusinessPointer(value: unknown): PointerClass {
  if (value === undefined || value === null || value === '') return { kind: 'none' }
  if (typeof value === 'string') {
    return OBJECT_ID_HEX.test(value)
      ? { kind: 'canonical', id: value.toLowerCase() }
      : { kind: 'atypical' }
  }
  if (typeof value === 'object') {
    const candidate = value as { toHexString?: unknown }
    if (typeof candidate.toHexString === 'function') {
      const hex = (candidate.toHexString as () => string)()
      if (typeof hex === 'string' && OBJECT_ID_HEX.test(hex)) {
        return { kind: 'canonical', id: hex.toLowerCase() }
      }
    }
  }
  return { kind: 'atypical' }
}

/**
 * Reconciliador de fichas huérfanas: solo son candidatas las fichas con
 * orfandad demostrada —puntero canónico a un negocio inexistente, o puntero
 * ausente/`null`/`''`— y con más de 15 minutos de vida (el margen deja fuera un
 * alta en curso que todavía no ha confirmado su negocio).
 *
 * Los atípicos (arrays, objetos, números, cadenas no canónicas…) y las fichas
 * sin `createdAt` o con una fecha inválida NO se borran nunca: solo se informan
 * aparte para revisión manual. Primero se calcula la lista de `_id` candidatos
 * con el driver (sin cast de Mongoose sobre `businessId`); la simulación cuenta
 * esa misma lista y la purga borra exactamente
 * `deleteMany({ _id: { $in: lista } })`, nunca por `businessId`. Por defecto
 * solo simula y lo deja en el log; el borrado masivo solo ocurre cuando
 * `ORPHAN_EMPLOYEES_PURGE` vale exactamente `'aplicar'`, porque las escrituras
 * masivas en producción las autoriza Manuel.
 */
export async function reconcileOrphanEmployees(now: Date = new Date()): Promise<OrphanEmployeeRun> {
  const apply = process.env.ORPHAN_EMPLOYEES_PURGE === 'aplicar'
  const cutoff = new Date(now.getTime() - ORPHAN_EMPLOYEE_AGE_MS)
  const db = (await clientPromise).db()
  const employees = db.collection<{ _id: ObjectId; businessId?: unknown; createdAt?: unknown; anonymizedAt?: unknown }>(
    'employees',
  )
  const all = await employees
    .find({}, { projection: { _id: 1, businessId: 1, createdAt: 1, anonymizedAt: 1 } })
    .toArray()

  const stale: Array<{ _id: ObjectId; pointer: PointerClass; anonymized: boolean }> = []
  let missingDate = 0
  for (const doc of all) {
    const createdAt = doc.createdAt
    if (!(createdAt instanceof Date) || Number.isNaN(createdAt.getTime())) {
      missingDate += 1
      continue
    }
    if (createdAt.getTime() >= cutoff.getTime()) continue
    stale.push({
      _id: doc._id,
      pointer: classifyBusinessPointer(doc.businessId),
      anonymized: doc.anonymizedAt !== undefined && doc.anonymizedAt !== null,
    })
  }

  const canonicalIds = Array.from(
    new Set(
      stale
        .filter((item): item is typeof item & { pointer: { kind: 'canonical'; id: string } } =>
          item.pointer.kind === 'canonical',
        )
        .map((item) => item.pointer.id),
    ),
  )

  const live = new Set<string>()
  if (canonicalIds.length > 0) {
    const lookup: Array<ObjectId | string> = []
    for (const id of canonicalIds) {
      lookup.push(new ObjectId(id), id)
    }
    const existing = await db
      .collection<{ _id: ObjectId | string }>('businesses')
      .find({ _id: { $in: lookup } }, { projection: { _id: 1 } })
      .toArray()
    for (const business of existing) {
      const key = classifyBusinessPointer(business._id)
      if (key.kind === 'canonical') live.add(key.id)
    }
  }

  const candidateIds: ObjectId[] = []
  let missingBusiness = 0
  let noPointer = 0
  let atypical = 0

  for (const item of stale) {
    const pointer = item.pointer
    if (pointer.kind === 'none') {
      // Una ficha anonimizada con turno o copia dentro del plazo conserva el
      // nombre: la purga general no puede saltarse la retención del cron.
      if (
        item.anonymized &&
        (await hasCurrentReference(
          db.collection('shifts'),
          db.collection(SHIFT_RECORDS_COLLECTION),
          item._id.toString(),
          retentionCutoff(now),
        ))
      ) {
        continue
      }
      noPointer += 1
      candidateIds.push(item._id)
      continue
    }
    if (pointer.kind === 'atypical') {
      // Ser atípico no demuestra orfandad: se informa, nunca se borra.
      atypical += 1
      continue
    }
    if (live.has(pointer.id)) continue
    missingBusiness += 1
    candidateIds.push(item._id)
  }

  const classes = { negocioInexistente: missingBusiness, sinPuntero: noPointer }
  const review = { atypical, missingDate }
  const total = candidateIds.length
  if (!apply) {
    console.info(
      `[orphan-employees] simulacion: ${total} fichas huerfanas de mas de 15 minutos (por borrar: negocio inexistente: ${missingBusiness}, sin puntero: ${noPointer}); revision manual: atipico, revisar a mano: ${atypical}, sin fecha: ${missingDate}; para borrarlas, ORPHAN_EMPLOYEES_PURGE=aplicar`,
    )
    return { mode: 'simulacion', wouldDelete: total, wouldDeleteByClass: classes, review }
  }
  if (total === 0) {
    console.info(
      `[orphan-employees] aplicar: 0 fichas huerfanas borradas; revision manual: atipico, revisar a mano: ${atypical}, sin fecha: ${missingDate}`,
    )
    return { mode: 'aplicar', deleted: 0, deletedByClass: classes, review }
  }
  const result = await employees.deleteMany({ _id: { $in: candidateIds } })
  console.info(
    `[orphan-employees] aplicar: ${result.deletedCount} fichas huerfanas borradas (negocio inexistente: ${missingBusiness}, sin puntero: ${noPointer}); revision manual: atipico, revisar a mano: ${atypical}, sin fecha: ${missingDate}`,
  )
  return { mode: 'aplicar', deleted: result.deletedCount, deletedByClass: classes, review }
}
