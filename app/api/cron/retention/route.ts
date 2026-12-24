import { ObjectId } from 'mongodb'
import { NextRequest } from 'next/server'
import { apiError, apiSuccess } from '@/lib/api/response'
import { clientPromise, connectDB } from '@/lib/mongodb/client'
import { finishPendingDeletions, reconcileOrphanEmployees } from '@/lib/account/deletion'
import {
  anonymizedEmployeeFilter,
  retentionCutoff,
  RETENTION_YEARS,
} from '@/lib/legal/retention'
import {
  SHIFT_RECORDS_COLLECTION,
  chunk,
  deleteExpiredRecords,
  findExpiredRecords,
  hasCurrentReference,
  purgeOrphanRecords,
  snapshotClosedShifts,
} from '@/lib/legal/shift-records'

// Cuantos registros purgados se devuelven como prueba. El resto solo se cuenta:
// la respuesta no puede crecer sin limite porque un dia venza todo de golpe.
const EVIDENCE_LIMIT = 20
// Los turnos se borran por tandas: un `$in` con miles de ids en una sola consulta
// es una factura que no hace falta pagar.
const DELETE_BATCH_SIZE = 200

// Purga diaria del registro de jornada. La llama Vercel Cron (ver vercel.json) con
// el secreto en la cabecera: sin `CRON_SECRET` configurado la ruta no hace nada, para
// que un despliegue a medias no deje un borrado de datos abierto a cualquiera.
//
// El plazo no se mide sobre el turno —sus fechas se pueden corregir— sino sobre la
// copia cerrada que se guarda al terminar (ver `lib/legal/shift-records.ts`). Primero
// se cierra lo que falte, después se purga lo vencido, y el turno se va con su
// registro. La pasada devuelve y registra lo que ha purgado y lo que conserva.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) return apiError('CRON_SECRET is not configured', 500)
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return apiError('Unauthorized', 401)
  }

  await connectDB()
  const db = (await clientPromise).db()
  const shifts = db.collection('shifts')
  const records = db.collection(SHIFT_RECORDS_COLLECTION)
  const employees = db.collection('employees')
  const businesses = db.collection('businesses')

  const now = new Date()
  const cutoff = retentionCutoff(now)

  // 1. Cada turno terminado deja su copia cerrada, una sola vez.
  const closedRecordsCreated = await snapshotClosedShifts(shifts, records)

  // 2. Se leen los vencidos por la hora de fin congelada en la copia cerrada.
  const purged = await findExpiredRecords(records, cutoff)
  const keptRecords = await records.countDocuments({ endTime: { $gte: cutoff } })

  // 3. El turno se borra antes que su copia. Si el proceso muere entre los dos
  //    borrados, la copia vencida sigue ahi y la siguiente pasada la borra; al
  //    reves, la pasada siguiente veria el turno vivo y recrearia la copia con
  //    la fecha editable del turno, alargando el plazo a su antojo.
  const expiredShiftIds = purged
    .map((record) => record.shiftId)
    .filter((shiftId) => ObjectId.isValid(shiftId))
    .map((shiftId) => new ObjectId(shiftId))
  let deletedShifts = 0
  for (const batch of chunk(expiredShiftIds, DELETE_BATCH_SIZE)) {
    const { deletedCount } = await shifts.deleteMany({ _id: { $in: batch } })
    deletedShifts += deletedCount
  }
  await deleteExpiredRecords(records, purged.map((record) => record.shiftId))

  // 2b. Lo que el paso 1 acaba de recrear de una cuenta ya borrada se va aquí.
  const orphanRecordsPurged = await purgeOrphanRecords(records, businesses)

  // Prueba de la pasada: queda en la respuesta y en el log, sin leer logs a mano.
  console.log(
    `[retention] corte ${cutoff.toISOString()}: ${closedRecordsCreated} registros cerrados creados, ` +
      `${purged.length} purgados, ${keptRecords} conservados, ${deletedShifts} turnos borrados, ` +
      `${orphanRecordsPurged} registros de negocios borrados`,
  )

  // La ficha anonimizada se queda mientras tenga turnos o copias cerradas dentro
  // del plazo en su negocio (sin puntero a negocio, en cualquiera): un turno se
  // puede reasignar o borrar, y la copia sigue siendo de quien lo trabajó. Cuando
  // vence la última referencia, se va el nombre con ella.
  const candidates = await employees.find(anonymizedEmployeeFilter()).toArray()
  let deletedEmployees = 0
  for (const employee of candidates) {
    const pointer: unknown = employee.businessId
    const noPointer = pointer === undefined || pointer === null || pointer === ''
    // Cualquier otro valor vacío es atípico: no se sabe de quién es, se conserva.
    if (!noPointer && !pointer) continue
    const owner = noPointer ? undefined : String(pointer)
    if (await hasCurrentReference(shifts, records, employee._id.toString(), cutoff, owner)) continue
    // El borrado exige lo mismo que la lectura: anonimizada y con ese puntero.
    const { deletedCount } = await employees.deleteOne({
      _id: employee._id,
      businessId: noPointer ? { $in: [null, ''] } : pointer,
      ...anonymizedEmployeeFilter(),
    })
    deletedEmployees += deletedCount
  }

  // Las cuentas marcadas en supresión quedaron sin acceso pero con la identidad
  // viva: aquí se termina lo que un borrado interrumpido dejó a medias. Las que
  // no se pueden alcanzar (sin `businessId`, o con un negocio que no consta como
  // del dueño) siguen marcadas y se declaran: `finishPendingDeletions()` deja un
  // warning con su identificador. La lista de todas las pendientes se consulta
  // sin leer logs:
  //   db.users.find({ deletionStartedAt: { $exists: true } }, { businessId: 1, deletionStartedAt: 1 })
  const deletions = await finishPendingDeletions()
  // Con el mismo instante, para que decida con el mismo corte de retención.
  const orphanEmployees = await reconcileOrphanEmployees(now)

  return apiSuccess({
    cutoff: cutoff.toISOString(),
    years: RETENTION_YEARS,
    closedRecords: {
      created: closedRecordsCreated,
      purged: purged.length,
      kept: keptRecords,
      orphanBusinesses: orphanRecordsPurged,
      purgedSample: purged.slice(0, EVIDENCE_LIMIT).map((record) => ({
        shiftId: record.shiftId,
        employeeId: record.employeeId,
        endTime: record.endTime.toISOString(),
      })),
    },
    deletedShifts,
    deletedEmployees,
    orphanEmployees,
    deletions: { completed: deletions.completed.length, pending: deletions.pending.length },
  })
}
