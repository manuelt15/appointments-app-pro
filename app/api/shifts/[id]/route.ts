import { NextRequest } from 'next/server'
import { resolveAuth } from '@/lib/api/auth'
import { apiSuccess, apiError } from '@/lib/api/response'
import { readJson } from '@/lib/api/json'
import { requestLocale } from '@/lib/i18n/request'
import { t } from '@/lib/i18n/translate'
import { buildConflictFilter } from '@/lib/shifts/conflicts'
import { SchedulingBusyError, withSchedulingLock } from '@/lib/shifts/scheduling-lock'
import { canonicalEmployeeId, isValidTimeRange, UpdateShiftSchema } from '@/lib/shifts/validation'
import { planningShift } from '@/lib/shifts/health-notes'
import { SHIFT_RECORDS_COLLECTION } from '@/lib/legal/shift-records'
import { connectDB } from '@/lib/mongodb/client'
import { Employee } from '@/lib/mongodb/models/Employee'
import { Shift } from '@/lib/mongodb/models/Shift'

/**
 * Un `_id` de turno es 24 hex. Cualquier otra cosa no puede nombrar un turno:
 * dársela a Mongo solo producía un CastError y un 500, así que se responde 404
 * antes de la primera consulta, igual que hace `/api/employees/[id]` con su id.
 */
const shiftIdPattern = /^[a-f\d]{24}$/i

async function parseShiftId(ctx: RouteContext<'/api/shifts/[id]'>) {
  const { id } = await ctx.params
  return shiftIdPattern.test(id) ? id : null
}

export async function GET(request: NextRequest, ctx: RouteContext<'/api/shifts/[id]'>) {
  const locale = requestLocale(request)
  const auth = await resolveAuth(request)
  if (!auth) return apiError('Unauthorized', 401)

  const id = await parseShiftId(ctx)
  if (!id) return apiError(t(locale, 'shifts.error.notFound'), 404)

  await connectDB()
  const shift = await Shift.findOne({ _id: id, businessId: auth.businessId }).lean()
  if (!shift) return apiError(t(locale, 'shifts.error.notFound'), 404)
  // Mismo criterio que el listado: la clave de API planifica sin leer las notas,
  // sin el historial y sin la categoria medica.
  return apiSuccess(auth.authType === 'api_key' ? planningShift(shift) : shift)
}

export async function PUT(request: NextRequest, ctx: RouteContext<'/api/shifts/[id]'>) {
  const locale = requestLocale(request)
  const auth = await resolveAuth(request)
  if (!auth) return apiError('Unauthorized', 401)

  const json = await readJson(request)
  if (!json.ok) return apiError(t(locale, 'shifts.error.invalidBody'), 400)
  const parsed = UpdateShiftSchema.safeParse(json.body)
  if (!parsed.success) return apiError(t(locale, 'shifts.error.validation'), 400, parsed.error.flatten())

  const id = await parseShiftId(ctx)
  if (!id) return apiError(t(locale, 'shifts.error.notFound'), 404)

  await connectDB()
  const initial = await Shift.findOne({ _id: id, businessId: auth.businessId }).select('employeeId')
  if (!initial) return apiError(t(locale, 'shifts.error.notFound'), 404)

  const lockEmployeeId = parsed.data.employeeId ?? canonicalEmployeeId(initial.employeeId)
  // El motivo no es un campo del turno: se guarda con la version anterior.
  const { reason, ...changes } = parsed.data

  try {
    const result = await withSchedulingLock(auth.businessId, lockEmployeeId, async (lease, session) => {
      const current = await Shift.findOne({ _id: id, businessId: auth.businessId }).session(session)
      if (!current) return { kind: 'notFound' as const }

      const employeeId = parsed.data.employeeId ?? canonicalEmployeeId(current.employeeId)
      if (employeeId !== lockEmployeeId) return { kind: 'stale' as const }

      const startTime = parsed.data.startTime ? new Date(parsed.data.startTime) : current.startTime
      const endTime = parsed.data.endTime ? new Date(parsed.data.endTime) : current.endTime

      // Un turno ya terminado es registro de jornada: si se cambia el empleado,
      // el inicio o el fin, la copia inmutable que conserva la retencion se
      // congela antes con los valores originales y no se toca (`$setOnInsert`),
      // asi que el plazo de cuatro anos no se mueve ni el turno cambia de manos
      // a espaldas de todos. Con un motivo escrito, la correccion se acepta y
      // queda registrada en `corrections` con la version anterior.
      const changesClosedShift = current.endTime.getTime() <= Date.now() &&
        (endTime.getTime() !== current.endTime.getTime() ||
          startTime.getTime() !== current.startTime.getTime() ||
          employeeId !== canonicalEmployeeId(current.employeeId))
      if (changesClosedShift && !reason?.trim()) {
        return { kind: 'closed' as const }
      }

      if (!isValidTimeRange(startTime, endTime)) return { kind: 'invalidRange' as const }

      const employee = await Employee.findOne({
        _id: employeeId,
        businessId: auth.businessId,
        isActive: true,
      }).session(session)
      if (!employee) return { kind: 'employeeNotFound' as const }

      // Shift.employeeId is a String while the lookup casts _id to ObjectId:
      // persist the resolved employee's canonical id so a row saved before this
      // fix stops being a second identity for the same person.
      const canonicalId = employee._id.toString()

      const conflict = await Shift.findOne(buildConflictFilter({
        businessId: auth.businessId,
        employeeId: canonicalId,
        startTime,
        endTime,
        excludeShiftId: id,
      })).session(session)
      if (conflict) return { kind: 'conflict' as const, conflictId: conflict._id.toString() }

      await lease.assertOwned()
      const shift = await Shift.findOneAndUpdate(
        { _id: id, businessId: auth.businessId, __v: current.__v },
        {
          $set: { ...changes, employeeId: canonicalId, startTime, endTime },
          // La version anterior no se pierde: queda con su fecha, quien la cambio
          // y, si el cliente lo manda, el motivo. Asi una correccion del registro
          // de jornada se puede reconstruir. No se guardan `notes` ni el tipo de
          // ausencia: las notas pueden ser medicas y una baja es dato de salud
          // (art. 9 del RGPD) que no debe quedarse anos en el historial.
          $push: {
            corrections: {
              at: new Date(),
              by: auth.userId ?? auth.authType,
              ...(reason ? { reason } : {}),
              employeeId: current.employeeId,
              startTime: current.startTime,
              endTime: current.endTime,
            },
          },
          $inc: { __v: 1 },
        },
        { new: true, session }
      )
      if (!shift) return { kind: 'stale' as const }

      // Una correccion de la salida de un turno cerrado no puede mover el plazo
      // de conservacion. El cron congela el cierre con el `endTime` que ve, y
      // puede no haber pasado todavia: sin esto, la primera correccion fijaria
      // el plazo a su antojo. Se congela aqui, con la hora original y dentro de
      // la misma transaccion. Si el registro ya existia, `$setOnInsert` no lo
      // toca.
      if (changesClosedShift) {
        // La conexion de mongoose, no la del driver: la sesion de la transaccion
        // viene de mongoose y asi los tipos y la transaccion son los mismos.
        // La clave es la del `_id` guardado, no la grafia de la URL: un id en
        // mayusculas encuentra el turno, pero no seria el mismo `shiftId` que
        // escribio el cron, y el registro quedaria duplicado e invisible para
        // el borrado.
        const recordId = String(current._id)
        await Shift.db.db!.collection(SHIFT_RECORDS_COLLECTION).updateOne(
          { shiftId: recordId },
          {
            // La copia es el registro de jornada de quien trabajo el turno: si
            // se reasigna a otra persona, el empleado de la copia es el
            // original (canonicalizado), no el nuevo, igual que sus horas.
            $setOnInsert: {
              shiftId: recordId,
              businessId: auth.businessId,
              employeeId: canonicalEmployeeId(current.employeeId),
              startTime: new Date(current.startTime),
              endTime: new Date(current.endTime),
              closedAt: new Date(),
            },
          },
          { upsert: true, session: session ?? undefined }
        )
      }

      return { kind: 'updated' as const, shift }
    })

    if (result.kind === 'notFound') return apiError(t(locale, 'shifts.error.notFound'), 404)
    if (result.kind === 'employeeNotFound') return apiError(t(locale, 'shifts.error.employeeNotFound'), 404)
    if (result.kind === 'closed') return apiError(t(locale, 'shifts.error.closed'), 409)
    if (result.kind === 'invalidRange') return apiError(t(locale, 'shifts.error.endAfterStart'), 400)
    if (result.kind === 'stale') return apiError(t(locale, 'shifts.error.stale'), 409)
    if (result.kind === 'conflict') {
      return apiError(t(locale, 'shifts.error.conflict'), 409, { conflictId: result.conflictId })
    }
    return apiSuccess(auth.authType === 'api_key' ? planningShift(result.shift) : result.shift)
  } catch (error) {
    if (error instanceof SchedulingBusyError) return apiError(t(locale, 'shifts.error.busy'), 503)
    throw error
  }
}

export async function DELETE(request: NextRequest, ctx: RouteContext<'/api/shifts/[id]'>) {
  const locale = requestLocale(request)
  const auth = await resolveAuth(request)
  if (!auth) return apiError('Unauthorized', 401)

  const id = await parseShiftId(ctx)
  if (!id) return apiError(t(locale, 'shifts.error.notFound'), 404)

  await connectDB()
  const initial = await Shift.findOne({ _id: id, businessId: auth.businessId }).select('employeeId')
  if (!initial) return apiError(t(locale, 'shifts.error.notFound'), 404)

  try {
    const result = await withSchedulingLock(auth.businessId, canonicalEmployeeId(initial.employeeId), async (lease, session) => {
      const current = await Shift.findOne({ _id: id, businessId: auth.businessId }).session(session)
      if (!current) return { kind: 'notFound' as const }

      // El registro de jornada se conserva cuatro años (art. 34.9 del Estatuto de
      // los Trabajadores, y asi lo dice el aviso de privacidad): un turno que ya
      // termino no se borra a mano. Lo purga el cron de retencion cuando vence su
      // plazo, y las correcciones se hacen con PUT, que guarda la version anterior.
      // Si el turno se corrigio y su salida nueva quedo en el futuro, la copia
      // cerrada sigue ahi: mientras exista, el turno no se borra.
      const frozen = await Shift.db.db!.collection(SHIFT_RECORDS_COLLECTION).findOne(
        { shiftId: String(current._id) },
        { projection: { _id: 1 } }
      )
      if (new Date(current.endTime).getTime() < Date.now() || frozen) {
        return { kind: 'pastLocked' as const }
      }

      await lease.assertOwned()
      const deleted = await Shift.deleteOne(
        { _id: id, businessId: auth.businessId, __v: current.__v },
        { session: session ?? undefined }
      )
      return deleted.deletedCount === 1 ? { kind: 'deleted' as const } : { kind: 'stale' as const }
    })

    if (result.kind === 'notFound') return apiError(t(locale, 'shifts.error.notFound'), 404)
    if (result.kind === 'stale') return apiError(t(locale, 'shifts.error.stale'), 409)
    if (result.kind === 'pastLocked') return apiError(t(locale, 'shifts.error.pastLocked'), 409)
    return apiSuccess({ deleted: true })
  } catch (error) {
    if (error instanceof SchedulingBusyError) return apiError(t(locale, 'shifts.error.busy'), 503)
    throw error
  }
}
