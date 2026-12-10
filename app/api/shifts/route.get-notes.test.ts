import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { resolveAuth } from '@/lib/api/auth'

const { shiftFind, shiftCount } = vi.hoisted(() => ({ shiftFind: vi.fn(), shiftCount: vi.fn() }))

vi.mock('@/lib/api/auth', () => ({ resolveAuth: vi.fn() }))
vi.mock('@/lib/mongodb/client', () => ({ connectDB: vi.fn(async () => undefined) }))
vi.mock('@/lib/mongodb/models/Employee', () => ({ Employee: {} }))
vi.mock('@/lib/mongodb/models/Shift', () => ({
  Shift: { find: shiftFind, countDocuments: shiftCount },
}))

import { GET } from './route'

const rows = () => [
  {
    _id: 's1',
    employeeId: 'e1',
    type: 'sick_leave',
    notes: 'diagnostico privado',
    startTime: new Date('2026-09-13T09:00:00.000Z'),
    endTime: new Date('2026-09-13T17:00:00.000Z'),
  },
]

const get = () => GET(new NextRequest('http://localhost/api/shifts'))

describe('GET /api/shifts y las notas de salud', () => {
  beforeEach(() => {
    vi.mocked(resolveAuth).mockReset()
    shiftFind.mockReset()
    shiftCount.mockReset()
    const chain = { sort: () => chain, skip: () => chain, limit: () => chain, lean: async () => rows() }
    shiftFind.mockReturnValue(chain)
    shiftCount.mockResolvedValue(1)
  })

  it('con clave de API devuelve los turnos sin notas ni la categoria medica', async () => {
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', authType: 'api_key' })
    const body = await (await get()).json()
    expect(body.data).toHaveLength(1)
    expect(body.data[0]).not.toHaveProperty('notes')
    expect(body.data[0]).toMatchObject({ _id: 's1', employeeId: 'e1', type: 'unavailable' })
    expect(JSON.stringify(body)).not.toContain('diagnostico privado')
    expect(JSON.stringify(body)).not.toContain('sick_leave')
  })

  it('con sesion humana conserva notes y la categoria real', async () => {
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', userId: 'u1', authType: 'session' })
    const body = await (await get()).json()
    expect(body.data[0].notes).toBe('diagnostico privado')
    expect(body.data[0].type).toBe('sick_leave')
  })
})
