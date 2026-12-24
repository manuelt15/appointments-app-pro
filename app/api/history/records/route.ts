import { NextRequest } from 'next/server'
import { z } from 'zod'
import { resolveAuth } from '@/lib/api/auth'
import { apiSuccess, apiError } from '@/lib/api/response'
import { requestLocale } from '@/lib/i18n/request'
import { t } from '@/lib/i18n/translate'
import { retentionCutoff } from '@/lib/legal/retention'
import { SHIFT_RECORDS_COLLECTION, type ShiftRecordFields } from '@/lib/legal/shift-records'
import { connectDB } from '@/lib/mongodb/client'
import { Business } from '@/lib/mongodb/models/Business'
import { Shift } from '@/lib/mongodb/models/Shift'
import { businessMonthRange } from '@/lib/shifts/business-history'
import { canonicalEmployeeId } from '@/lib/shifts/validation'

const QuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(100),
})

/**
 * Registro de jornada de un mes, leído de las copias cerradas y nunca de los
 * turnos editables. Solo para la sesión del dueño.
 */
export async function GET(request: NextRequest) {
  const locale = requestLocale(request)
  const auth = await resolveAuth(request)
  if (!auth) return apiError('Unauthorized', 401)
  if (auth.authType !== 'session') return apiError('Forbidden', 403)

  const parsed = QuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams.entries()))
  if (!parsed.success) return apiError(t(locale, 'shifts.error.validation'), 400, parsed.error.flatten())
  const { month, page, limit } = parsed.data

  await connectDB()
  const business = await Business.findOne({ _id: auth.businessId })
    .select('timezone')
    .lean<{ timezone?: string }>()
  const [year, monthNumber] = month.split('-').map(Number)
  const range = businessMonthRange(year, monthNumber - 1, business?.timezone ?? 'Europe/Madrid')

  const records = Shift.db.db!.collection<ShiftRecordFields>(SHIFT_RECORDS_COLLECTION)
  const filter = {
    businessId: auth.businessId,
    startTime: { $lt: range.end },
    endTime: { $gt: range.start, $gte: retentionCutoff() },
  }

  const [rows, total] = await Promise.all([
    records
      .find(filter, { projection: { employeeId: 1, startTime: 1, endTime: 1 } })
      .sort({ startTime: 1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    records.countDocuments(filter),
  ])

  const data = rows.map((row) => ({
    id: String(row._id),
    employeeId: canonicalEmployeeId(row.employeeId),
    startTime: row.startTime,
    endTime: row.endTime,
  }))

  return apiSuccess(data, 200, { total, page, limit })
}
