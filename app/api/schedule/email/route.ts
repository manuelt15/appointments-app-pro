import { NextRequest } from 'next/server'
import { resolveAuth } from '@/lib/api/auth'
import { apiSuccess, apiError } from '@/lib/api/response'
import { requestLocale } from '@/lib/i18n/request'
import { t } from '@/lib/i18n/translate'
import { connectDB } from '@/lib/mongodb/client'
import { Business } from '@/lib/mongodb/models/Business'
import { Employee } from '@/lib/mongodb/models/Employee'
import { Shift } from '@/lib/mongodb/models/Shift'
import {
  EmailProviderNotConfigured,
  isEmailConfigured,
  prepareWeeklyEmails,
  sendEmail,
} from '@/lib/schedule/email'
import { toPlainEmployee, toPlainShift } from '@/lib/schedule/serialize'
import { planningShift } from '@/lib/shifts/health-notes'
import { buildEmployeeWeeks, resolveWeekStart, weekEnd } from '@/lib/schedule/week'

export async function POST(request: NextRequest) {
  // Idioma de la cookie que escribe la interfaz. Sin cookie (cron o tarea
  // interna) requestLocale devuelve el idioma por defecto de la app: español.
  const locale = requestLocale(request)
  const auth = await resolveAuth(request)
  if (!auth) return apiError('Unauthorized', 401)
  // La clave delegada no recibe direcciones de correo por esta vía, ni con
  // proveedor ni sin él: la sesión humana es la única que ve destinatarios.
  const isHumanSession = auth.authType === 'session'

  const body = await request.json().catch(() => ({}))
  await connectDB()
  const business = await Business.findById(auth.businessId)
    .select('name timezone')
    .lean<{ name: string; timezone?: string }>()
  const timeZone = business?.timezone ?? 'Europe/Madrid'
  const weekStart = resolveWeekStart(body?.week ?? null, timeZone)
  const end = weekEnd(weekStart, timeZone)

  const [employees, shifts] = await Promise.all([
    Employee.find({ businessId: auth.businessId, isActive: true }).lean(),
    Shift.find({
      businessId: auth.businessId,
      startTime: { $lt: end },
      endTime: { $gt: weekStart },
    }).lean(),
  ])

  // Mismo criterio que en el PDF: una clave delegada no recibe la categoria medica.
  const plainShifts = shifts.map((shift) =>
    toPlainShift(auth.authType === 'api_key' ? planningShift(shift) : shift)
  )

  const weeks = buildEmployeeWeeks(
    employees.map(toPlainEmployee),
    plainShifts,
    weekStart,
    timeZone,
    locale
  )
  const { ready, skipped } = prepareWeeklyEmails(
    business?.name ?? t(locale, 'email.schedule.defaultBusiness'),
    weekStart,
    timeZone,
    weeks,
    locale
  )

  if (!isEmailConfigured()) {
    return apiSuccess({
      sent: 0,
      prepared: ready.length,
      skipped,
      ...(isHumanSession
        ? { recipients: ready.map((message) => ({ name: message.employeeName, to: message.to })) }
        : {}),
      configured: false,
    })
  }

  const failed: { employeeName: string; reason: string }[] = []
  let sent = 0

  for (const message of ready) {
    try {
      await sendEmail()
      sent += 1
    } catch (error) {
      if (error instanceof EmailProviderNotConfigured) {
        return apiError(t(locale, 'shifts.error.emailProvider'), 503)
      }
      failed.push({
        employeeName: message.employeeName,
        // El texto del proveedor puede nombrar al destinatario: a la clave
        // delegada solo le llega un motivo genérico.
        reason:
          isHumanSession && error instanceof Error
            ? error.message
            : t(locale, 'shifts.error.delivery'),
      })
    }
  }

  return apiSuccess({ sent, prepared: ready.length, skipped, failed, configured: true })
}
