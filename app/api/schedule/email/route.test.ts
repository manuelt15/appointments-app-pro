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

  it('clave de API sin proveedor: la respuesta no lleva ninguna dirección de correo', async () => {
    mocks.isConfigured.mockReturnValue(false)
    mocks.resolveAuth.mockResolvedValue({ businessId: 'b1', authType: 'api_key' })

    const response = await POST(request())
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data.configured).toBe(false)
    expect(body.data.prepared).toBe(1)
    expect(body.data.recipients).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('ana@example.com')
  })

  it('clave de API con proveedor: tampoco filtra direcciones, ni siquiera en el error', async () => {
    mocks.isConfigured.mockReturnValue(true)
    mocks.resolveAuth.mockResolvedValue({ businessId: 'b1', authType: 'api_key' })
    mocks.send.mockRejectedValue(new Error('Fallo al entregar a ana@example.com'))

    const response = await POST(request())
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data.configured).toBe(true)
    expect(body.data.sent).toBe(0)
    expect(body.data.failed).toHaveLength(1)
    expect(JSON.stringify(body)).not.toContain('ana@example.com')
  })
})
