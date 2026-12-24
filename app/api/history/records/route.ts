import { NextRequest, type NextResponse } from 'next/server'
import { z } from 'zod'
import { resolveAuth } from '@/lib/api/auth'
import { apiSuccess, apiError } from '@/lib/api/response'
import type { Locale } from '@/lib/i18n/locales'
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
})

/** Por encima no se entrega nada: un registro a medias pasaría por completo. */
const MAX_RECORDS = 10_000
const MAX_QUERY_MS = 3000

/**
 * Registro de jornada de un mes, leído de las copias cerradas y nunca de los
 * turnos editables. Solo para la sesión del dueño. Sin páginas: una sola lectura,
 * que se entrega entera o no se entrega.
 */
export async function GET(request: NextRequest) {
  // El corte de retención se fija aquí, una vez para toda la petición.
  const cutoff = retentionCutoff()
  const locale = requestLocale(request)

  let response: NextResponse
  try {
    response = await readMonth(request, locale, cutoff)
  } catch (error) {
    console.error('history records', error)
    response = apiError(t(locale, 'history.recordError'), 500)
  }
  response.headers.set('Cache-Control', 'no-store')
  return response
}

async function readMonth(request: NextRequest, locale: Locale, cutoff: Date) {
  const auth = await resolveAuth(request)
  if (!auth) return apiError('Unauthorized', 401)
  if (auth.authType !== 'session') return apiError('Forbidden', 403)

  const parsed = QuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams.entries()))
  if (!parsed.success) return apiError(t(locale, 'shifts.error.validation'), 400, parsed.error.flatten())

  await connectDB()
  const business = await Business.findOne({ _id: auth.businessId })
    .select('timezone')
    .lean<{ timezone?: string }>()
  const [year, monthNumber] = parsed.data.month.split('-').map(Number)
  const range = businessMonthRange(year, monthNumber - 1, business?.timezone ?? 'Europe/Madrid')

  const rows = await Shift.db.db!
    .collection<ShiftRecordFields>(SHIFT_RECORDS_COLLECTION)
    .find(
      {
        businessId: auth.businessId,
        startTime: { $lt: range.end },
        endTime: { $gt: range.start, $gte: cutoff },
      },
      {
        projection: { employeeId: 1, startTime: 1, endTime: 1 },
        readPreference: 'primary',
        allowDiskUse: false,
        allowPartialResults: false,
        maxTimeMS: MAX_QUERY_MS,
      },
    )
    .sort({ startTime: 1, _id: 1 })
    .limit(MAX_RECORDS + 1)
    .toArray()

  if (rows.length > MAX_RECORDS) {
    return apiError(t(locale, 'history.recordError'), 422, { reason: 'too_many_records', max: MAX_RECORDS })
  }

  return apiSuccess(rows.map((row) => ({
    id: String(row._id),
    employeeId: canonicalEmployeeId(row.employeeId),
    startTime: row.startTime,
    endTime: row.endTime,
  })))
}
