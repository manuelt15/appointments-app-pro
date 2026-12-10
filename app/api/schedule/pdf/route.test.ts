import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  resolveAuth: vi.fn(),
  findBusiness: vi.fn(),
  findEmployees: vi.fn(),
  findShifts: vi.fn(),
  buildWeeks: vi.fn(() => []),
  buildPdf: vi.fn(async () => Buffer.from('pdf')),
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
vi.mock('@/lib/schedule/pdf', () => ({ buildSchedulePdf: mocks.buildPdf }))
vi.mock('@/lib/schedule/week', async () => {
  const actual = await vi.importActual<typeof import('@/lib/schedule/week')>('@/lib/schedule/week')
  return { ...actual, buildEmployeeWeeks: mocks.buildWeeks }
})
vi.mock('@/lib/i18n', () => ({ getLocale: async () => 'es', t: (_locale: string, key: string) => key }))

import { GET } from './route'

const BUSINESS = '64b000000000000000000001'

function shift() {
  return {
    _id: '64b000000000000000000002',
    businessId: BUSINESS,
    employeeId: '64b000000000000000000003',
    startTime: '2026-12-14T09:00:00.000Z',
    endTime: '2026-12-14T17:00:00.000Z',
    type: 'sick_leave',
    notes: 'Parte de baja con el diagnostico',
    corrections: [{ notes: 'nota anterior de salud' }],
  }
}

function request() {
  return new NextRequest('http://localhost:3000/api/schedule/pdf?week=2026-12-14')
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findBusiness.mockResolvedValue({ name: 'Negocio', timezone: 'Europe/Madrid' })
  mocks.findEmployees.mockResolvedValue([])
  mocks.findShifts.mockResolvedValue([shift()])
  mocks.buildWeeks.mockReturnValue([])
})

describe('PDF del cuadrante por clave delegada', () => {
  it('no entrega la categoria medica ni las notas de un turno de baja', async () => {
    mocks.resolveAuth.mockResolvedValue({ businessId: BUSINESS, authType: 'api_key' })

    const response = await GET(request())

    expect(response.status).toBe(200)
    const received = (mocks.buildWeeks.mock.calls[0] as unknown[])[1] as Array<Record<string, unknown>>
    expect(received[0].type).toBe('unavailable')
    expect(received[0]).not.toHaveProperty('notes')
    expect(received[0]).not.toHaveProperty('corrections')
  })

  it('una sesion humana sigue viendo la baja tal cual', async () => {
    mocks.resolveAuth.mockResolvedValue({ businessId: BUSINESS, authType: 'session' })

    const response = await GET(request())

    expect(response.status).toBe(200)
    const received = (mocks.buildWeeks.mock.calls[0] as unknown[])[1] as Array<Record<string, unknown>>
    expect(received[0].type).toBe('sick_leave')
    expect(received[0].notes).toBe('Parte de baja con el diagnostico')
  })
})
