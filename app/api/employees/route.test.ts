import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { resolveAuth } from '@/lib/api/auth'
import { Employee } from '@/lib/mongodb/models/Employee'
import { GET, POST } from './route'

vi.mock('@/lib/api/auth', () => ({ resolveAuth: vi.fn() }))
vi.mock('@/lib/mongodb/client', () => ({ connectDB: vi.fn(async () => undefined) }))
vi.mock('@/lib/mongodb/models/Employee', () => ({ Employee: { create: vi.fn(), find: vi.fn() } }))

const post = (body: string) =>
  new NextRequest('http://localhost/api/employees', { method: 'POST', body })

const get = () => new NextRequest('http://localhost/api/employees', { method: 'GET' })

const fullRow = () => ({
  _id: '507f1f77bcf86cd799439011',
  businessId: 'b1',
  fullName: 'Ana',
  email: 'ana@example.com',
  phone: '600000000',
  birthday: '1990-05-04',
  startDate: '2024-01-15',
  color: '#6366f1',
  isActive: true,
  anonymizedAt: null,
})

describe('GET /api/employees', () => {
  beforeEach(() => {
    vi.mocked(resolveAuth).mockReset()
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', authType: 'session' })
    vi.mocked(Employee.find).mockReset()
    vi.mocked(Employee.find).mockReturnValue({
      lean: async () => [fullRow()],
    } as never)
  })

  it('con clave de API devuelve solo los campos de planificacion', async () => {
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', authType: 'api_key' })

    const response = await GET(get())
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data).toEqual([
      { _id: '507f1f77bcf86cd799439011', fullName: 'Ana', color: '#6366f1', isActive: true },
    ])
    const raw = JSON.stringify(body)
    expect(raw).not.toContain('ana@example.com')
    expect(raw).not.toContain('600000000')
    expect(raw).not.toContain('1990-05-04')
    expect(raw).not.toContain('2024-01-15')
  })

  it('con sesion sigue devolviendo la ficha completa', async () => {
    const body = await (await GET(get())).json()

    expect(body.data[0]).toMatchObject({
      email: 'ana@example.com',
      phone: '600000000',
      birthday: '1990-05-04',
      startDate: '2024-01-15',
    })
  })
})

describe('POST /api/employees', () => {
  beforeEach(() => {
    vi.mocked(resolveAuth).mockReset()
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', authType: 'session' })
    vi.mocked(Employee.create).mockReset()
  })

  it('con una clave de API responde 403 y no crea el empleado', async () => {
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', authType: 'api_key' })

    const response = await POST(post(JSON.stringify({ fullName: 'Ana', email: 'ana@example.com' })))

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ success: false, error: expect.stringContaining('sesión') })
    expect(Employee.create).not.toHaveBeenCalled()
  })

  it('responde 400 a un cuerpo que no es JSON, sin crear el empleado', async () => {
    const response = await POST(post('{'))

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      success: false,
      error: 'El cuerpo de la petición no es un JSON válido',
    })
    expect(Employee.create).not.toHaveBeenCalled()
  })

  it('rechaza un telefono que no cabria en el campo guardado', async () => {
    const response = await POST(
      post(JSON.stringify({ fullName: 'Ana', phone: '9'.repeat(33) })),
    )

    expect(response.status).toBe(400)
    expect(Employee.create).not.toHaveBeenCalled()
  })
})
