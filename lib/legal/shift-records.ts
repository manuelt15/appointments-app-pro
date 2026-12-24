import { ObjectId, type Collection, type Document } from 'mongodb'
import { canonicalEmployeeId } from '@/lib/shifts/validation'
import { closedShiftFilter, expiredRecordFilter } from './retention'

/**
 * La copia cerrada de un turno: lo que se conserva cuatro años.
 *
 * Se escribe **una sola vez**, cuando el turno ya ha terminado, con `$setOnInsert`.
 * A partir de ahí no se actualiza: aunque alguien mueva el turno (o una escritura
 * antigua lo haga), el registro mantiene la hora de fin con la que se cerró, así que
 * el plazo de retención no se puede alargar ni acortar editando fechas. Y como vive
 * en su propia colección, sobrevive si el turno se borra.
 *
 * No guarda `notes` ni `type`: el registro de jornada necesita la hora y a quién
 * corresponde, no el diagnóstico. Así el dato de salud no se queda cuatro años en
 * una copia que ya no hace falta.
 */
export const SHIFT_RECORDS_COLLECTION = 'shiftrecords'

export type ShiftRecordFields = {
  shiftId: string
  businessId: string
  employeeId: string
  startTime: Date
  endTime: Date
  closedAt: Date
}

export type PurgedShiftRecord = {
  shiftId: string
  employeeId: string
  endTime: Date
}

type ShiftRow = {
  _id: unknown
  businessId: unknown
  employeeId: unknown
  startTime: Date | string
  endTime: Date | string
}

type RecordRow = {
  shiftId: unknown
  employeeId: unknown
  endTime: Date | string
}

/** Tandas de escritura: un `bulkWrite` con miles de operaciones en una sola
 * llamada es una factura que no hace falta pagar. */
const WRITE_BATCH_SIZE = 500

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size))
  }
  return batches
}

/**
 * Cierra en un registro inmutable cada turno terminado que todavía no lo tenga.
 *
 * Idempotente: correrlo dos veces no duplica nada y no reescribe el cierre, así que
 * puede repetirse en cada pasada del cron sin miedo. Devuelve cuántos registros
 * nuevos ha creado.
 */
export async function snapshotClosedShifts(
  shifts: Collection<Document>,
  records: Collection<Document>,
  now: Date = new Date(),
): Promise<number> {
  const closed = (await shifts
    .find(closedShiftFilter(now), {
      projection: { businessId: 1, employeeId: 1, startTime: 1, endTime: 1 },
    })
    .toArray()) as unknown as ShiftRow[]

  if (closed.length === 0) return 0

  const operations = closed.map((shift) => {
    const shiftId = String(shift._id)
    return {
      updateOne: {
        filter: { shiftId },
        update: {
          $setOnInsert: {
            shiftId,
            businessId: String(shift.businessId),
            employeeId: String(shift.employeeId),
            startTime: new Date(shift.startTime),
            endTime: new Date(shift.endTime),
            closedAt: now,
          } satisfies ShiftRecordFields,
        },
        upsert: true,
      },
    }
  })

  let created = 0
  for (const batch of chunk(operations, WRITE_BATCH_SIZE)) {
    created += (await records.bulkWrite(batch)).upsertedCount
  }
  return created
}

/**
 * Barre los registros cuyo negocio ya no existe.
 *
 * Cierra la carrera entre la supresión de una cuenta y este cierre de turnos: si
 * la cuenta se borra entre la lectura de turnos y la escritura, el registro se
 * recrea y se quedaría para siempre, porque la purga por fecha solo mira los que
 * han vencido. Se llama al final de la misma pasada, así que lo que se cuele se
 * va antes de que la pasada termine. También limpia los que deje una supresión
 * interrumpida.
 */
export async function purgeOrphanRecords(
  records: Collection<Document>,
  businesses: Collection<Document>,
): Promise<number> {
  const known = (await records.distinct('businessId')) as string[]
  if (known.length === 0) return 0

  const objectIds = known.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id))
  const alive = new Set(
    (await businesses.find({ _id: { $in: objectIds } }, { projection: { _id: 1 } }).toArray()).map(
      (business) => String(business._id),
    ),
  )
  const orphans = known.filter((id) => !alive.has(id))
  if (orphans.length === 0) return 0

  let deleted = 0
  for (const batch of chunk(orphans, WRITE_BATCH_SIZE)) {
    deleted += (await records.deleteMany({ businessId: { $in: batch } })).deletedCount
  }
  return deleted
}

/**
 * ¿Queda algo dentro del plazo que apunte a esta ficha? Un turno vivo, o una
 * copia cerrada que acabe en el corte o después. Sin `businessId` (ficha sin
 * puntero) se mira en todos los negocios: no hay ninguno al que restringir. Las
 * filas antiguas pueden guardar el id en mayúsculas.
 */
export async function hasCurrentReference(
  shifts: Pick<Collection<Document>, 'countDocuments'>,
  records: Pick<Collection<Document>, 'countDocuments'>,
  employeeId: string,
  cutoff: Date,
  businessId?: string,
): Promise<boolean> {
  const reference = {
    ...(businessId === undefined ? {} : { businessId }),
    employeeId: { $regex: `^${canonicalEmployeeId(employeeId)}$`, $options: 'i' },
  }
  if ((await shifts.countDocuments(reference)) > 0) return true
  return (await records.countDocuments({ ...reference, endTime: { $gte: cutoff } })) > 0
}

/**
 * Lee los registros cuyo cierre ya venció, sin borrarlos: la ruta de retención
 * borra antes los turnos y después sus copias para que una purga interrumpida no
 * deje un turno vencido sin registro ni permita que la pasada siguiente lo
 * recree con la fecha editable del turno.
 */
export async function findExpiredRecords(
  records: Collection<Document>,
  cutoff: Date,
): Promise<PurgedShiftRecord[]> {
  const expired = (await records
    .find(expiredRecordFilter(cutoff), { projection: { shiftId: 1, employeeId: 1, endTime: 1 } })
    .sort({ endTime: 1 })
    .toArray()) as unknown as RecordRow[]

  return expired.map((record) => ({
    shiftId: String(record.shiftId),
    employeeId: String(record.employeeId),
    endTime: new Date(record.endTime),
  }))
}

/**
 * Borra las copias indicadas por `shiftId`, nunca por fecha: si entre la
 * lectura y el borrado entrase un registro nuevo con la misma fecha, no se lo
 * lleva por delante. Se llama después de borrar los turnos.
 */
export async function deleteExpiredRecords(
  records: Collection<Document>,
  shiftIds: readonly string[],
): Promise<number> {
  if (shiftIds.length === 0) return 0
  return (await records.deleteMany({ shiftId: { $in: [...shiftIds] } })).deletedCount
}

/**
 * Borra los registros cuyo cierre ya venció y devuelve lo que ha purgado. Se
 * conserva para llamadas sueltas; la ruta del cron usa `findExpiredRecords` y
 * `deleteExpiredRecords` por separado para borrar primero los turnos.
 */
export async function purgeExpiredRecords(
  records: Collection<Document>,
  cutoff: Date,
): Promise<PurgedShiftRecord[]> {
  const purged = await findExpiredRecords(records, cutoff)
  await deleteExpiredRecords(records, purged.map((record) => record.shiftId))
  return purged
}
