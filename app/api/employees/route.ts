import { NextRequest } from 'next/server'
import { z } from 'zod'
import { resolveAuth } from '@/lib/api/auth'
import { apiSuccess, apiError } from '@/lib/api/response'
import { readJson } from '@/lib/api/json'
import { requestLocale } from '@/lib/i18n/request'
import { t } from '@/lib/i18n/translate'
import { connectDB } from '@/lib/mongodb/client'
import { Employee } from '@/lib/mongodb/models/Employee'
import { isCalendarDate } from '@/lib/shifts/calendar-date'
import { employeeEmail, employeeName } from '@/lib/employees/fields'
import { planningEmployees } from '@/lib/employees/planning'

const calendarDate = z.string().refine(isCalendarDate, 'Expected a YYYY-MM-DD date')

const CreateSchema = z.object({
  fullName: employeeName,
  email: employeeEmail.optional().nullable(),
  phone: z.string().max(32, 'Phone is too long').optional().nullable(),
  birthday: calendarDate.optional().nullable(),
  startDate: calendarDate.optional().nullable(),
  color: z.string().max(32, 'Color is too long').default('#6366f1'),
})

export async function GET(request: NextRequest) {
  const auth = await resolveAuth(request)
  if (!auth) return apiError('Unauthorized', 401)

  await connectDB()
  const employees = await Employee.find({ businessId: auth.businessId, isActive: true }).lean()
  const body = auth.authType === 'api_key' ? planningEmployees(employees) : employees
  return apiSuccess(body)
}

export async function POST(request: NextRequest) {
  const locale = requestLocale(request)
  const auth = await resolveAuth(request)
  if (!auth) return apiError('Unauthorized', 401)
  // Crear fichas escribe datos personales: solo sesion, como DELETE. El MCP no usa esta ruta.
  if (auth.authType !== 'session') return apiError(t(locale, 'employees.error.sessionRequired'), 403)

  const json = await readJson(request)
  if (!json.ok) return apiError(t(locale, 'shifts.error.invalidBody'), 400)
  const parsed = CreateSchema.safeParse(json.body)
  if (!parsed.success) return apiError(t(locale, 'shifts.error.validation'), 400, parsed.error.flatten())

  await connectDB()
  const employee = await Employee.create({ ...parsed.data, businessId: auth.businessId })

  return apiSuccess(employee, 201)
}
