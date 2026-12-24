import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  resolveAuth: vi.fn(),
  findBusiness: vi.fn(),
  findEmployees: vi.fn(),
  findShifts: vi.fn(),
  isConfigured: vi.fn(),
  prepare: vi.fn(),
  send: vi.fn(),
}))

vi.mock('@/lib/api/auth', () => ({ resolveAuth: mocks.resolveAuth }))
vi.mock('@/lib/mongodb/client', () => ({ connectDB: vi.fn(async () => undefined) }))
vi.mock('@/lib/mongodb/models/Business', () => ({
  Business: { findById: () => ({ select: () => ({ lean: mocks.findBusiness }) }) },
}))
vi.mock('@/lib/mongodb/models/Employee', () => ({
  Employee: { find: () => ({ lean: mocks.findEmployees }) },
}))
vi.mock('@/lib/mongodb/models/Shift', () => ({
  Shift: { find: () => ({ lean: mocks.findShifts }) },
}))
vi.mock('@/lib/schedule/email', () => {
  class EmailProviderNotConfigured extends Error {}
  return {
    EmailProviderNotConfigured,
    isEmailConfigured: mocks.isConfigured,
    prepareWeeklyEmails: mocks.prepare,
    sendEmail: mocks.send,
  }
})
vi.mock('@/lib/i18n/request', () => ({ requestLocale: () => 'es' }))

import { apiError } from '@/lib/api/response'
import { POST } from './route'

function request() {
  return new NextRequest('http://localhost/api/schedule/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ week: '2026-12-14' }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveAuth.mockResolvedValue({ businessId: 'b1', userId: 'u1', authType: 'session' })
  mocks.findBusiness.mockResolvedValue({ name: 'Bar Pepe', timezone: 'Europe/Madrid' })
  mocks.findEmployees.mockResolvedValue([])
  mocks.findShifts.mockResolvedValue([])
  mocks.prepare.mockReturnValue({
    ready: [
      {
        employeeId: 'e1',
        employeeName: 'Ana',
        to: 'ana@example.com',
        subject: 'Tu horario',
        body: 'Hola Ana',
      },
    ],
    skipped: [{ employeeName: 'Luis', reason: 'No email address' }],
  })
  mocks.send.mockResolvedValue(undefined)
})

describe('POST /api/schedule/email', () => {
  it('sesión sin proveedor: devuelve los destinatarios con su correo, como siempre', async () => {
    mocks.isConfigured.mockReturnValue(false)

    const response = await POST(request())
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data).toEqual({
      sent: 0,
      prepared: 1,
      skipped: [{ employeeName: 'Luis', reason: 'No email address' }],
      recipients: [{ name: 'Ana', to: 'ana@example.com' }],
      configured: false,
    })
    expect(JSON.stringify(body)).toContain('ana@example.com')
  })

  it('sesión con proveedor: mantiene la respuesta de envío, como siempre', async () => {
    mocks.isConfigured.mockReturnValue(true)

    const response = await POST(request())
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data).toEqual({
      sent: 1,
      prepared: 1,
      skipped: [{ employeeName: 'Luis', reason: 'No email address' }],
      failed: [],
      configured: true,
    })
    expect(mocks.send).toHaveBeenCalledTimes(1)
  })

  it('sesión con proveedor: conserva el motivo del error del proveedor', async () => {
    mocks.isConfigured.mockReturnValue(true)
    mocks.send.mockRejectedValue(new Error('Buzón lleno'))

    const response = await POST(request())
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data.failed).toHaveLength(1)
    expect(body.data.failed[0].reason).toBe('Buzón lleno')
  })

  it('sesión: si el proveedor no está disponible al enviar, responde 503', async () => {
    mocks.isConfigured.mockReturnValue(true)
    const { EmailProviderNotConfigured } = await import('@/lib/schedule/email')
    mocks.send.mockRejectedValue(new EmailProviderNotConfigured())

    const response = await POST(request())

    expect(response.status).toBe(503)
  })

  it('sin autenticación o con clave inválida: 401', async () => {
    mocks.resolveAuth.mockResolvedValue(null)

    const response = await POST(request())

    expect(response.status).toBe(401)
    expect(mocks.findEmployees).not.toHaveBeenCalled()
  })

  describe('clave de API: la ruta queda reservada a la sesión', () => {
    // La preparación es la real: la respuesta no puede depender de la ficha.
    beforeEach(async () => {
      const actual = await vi.importActual<typeof import('@/lib/schedule/email')>('@/lib/schedule/email')
      mocks.prepare.mockImplementation(actual.prepareWeeklyEmails)
      mocks.send.mockRejectedValue(new Error('Fallo al entregar a ana@example.com'))
      mocks.resolveAuth.mockResolvedValue({ businessId: 'b1', authType: 'api_key' })
    })

    const emails: Array<[string, string | undefined]> = [
      ['ausente', undefined],
      ['inválido', 'no-es-un-correo'],
      ['válido', 'ana@example.com'],
    ]
    const shift = {
      _id: 's1',
      employeeId: 'e1',
      startTime: new Date('2026-12-15T08:00:00.000Z'),
      endTime: new Date('2026-12-15T16:00:00.000Z'),
      type: 'work',
    }
    const cases = emails.flatMap(([label, email]) =>
      [false, true].flatMap((configured) =>
        [false, true].map((withShift) => ({ label, email, configured, withShift })),
      ),
    )

    it.each(cases)(
      'correo $label, proveedor $configured, con turno $withShift: 403 idéntico y sin trabajo',
      async ({ email, configured, withShift }) => {
        mocks.isConfigured.mockReturnValue(configured)
        mocks.findEmployees.mockResolvedValue([{ _id: 'e1', fullName: 'Ana', email }])
        mocks.findShifts.mockResolvedValue(withShift ? [shift] : [])
        const incoming = request()
        const readBody = vi.spyOn(incoming, 'json')

        const response = await POST(incoming)

        expect(response.status).toBe(403)
        expect(await response.json()).toEqual(await apiError('Forbidden', 403).json())
        expect(readBody).not.toHaveBeenCalled()
        for (const untouched of [mocks.findBusiness, mocks.findEmployees, mocks.findShifts, mocks.prepare, mocks.send]) {
          expect(untouched).not.toHaveBeenCalled()
        }
      },
    )
  })
})
