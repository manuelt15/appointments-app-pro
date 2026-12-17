import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { resolveAuth } from '@/lib/api/auth'
import { userStillExists } from '@/lib/auth/session-user'
import { Business } from '@/lib/mongodb/models/Business'
import { Employee } from '@/lib/mongodb/models/Employee'
import { GET, POST } from './route'

vi.mock('@/lib/api/auth', () => ({ resolveAuth: vi.fn() }))
vi.mock('@/lib/auth/session-user', () => ({ userStillExists: vi.fn() }))
vi.mock('@/lib/mongodb/client', () => ({ connectDB: vi.fn(async () => undefined) }))
vi.mock('@/lib/mongodb/models/Business', () => ({ Business: { exists: vi.fn() } }))
vi.mock('@/lib/mongodb/models/Employee', () => ({
  Employee: { create: vi.fn(), find: vi.fn(), deleteOne: vi.fn() },
}))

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
    vi.mocked(resolveAuth).mockResolvedValue({
      businessId: 'b1',
      userId: 'u1',
      authType: 'session',
    })
    vi.mocked(Employee.create).mockReset()
    vi.mocked(Employee.deleteOne).mockReset()
    vi.mocked(Employee.deleteOne).mockResolvedValue({ deletedCount: 1 } as never)
    vi.mocked(Business.exists).mockReset()
    vi.mocked(Business.exists).mockResolvedValue({ _id: 'b1' } as never)
    vi.mocked(userStillExists).mockReset()
    vi.mocked(userStillExists).mockResolvedValue(true)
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

  it('crea el empleado si el negocio sigue existiendo y el dueño no está marcado', async () => {
    vi.mocked(Employee.create).mockResolvedValue({
      _id: 'e1',
      businessId: 'b1',
      fullName: 'Ana',
    } as never)

    const response = await POST(post(JSON.stringify({ fullName: 'Ana' })))

    expect(response.status).toBe(201)
    expect(Employee.create).toHaveBeenCalledWith(expect.objectContaining({ businessId: 'b1' }))
    expect(Employee.deleteOne).not.toHaveBeenCalled()
  })

  it('si el negocio desaparece durante el alta, borra el empleado recién creado y responde 409', async () => {
    // Carrera: la autorización resolvió el negocio y el borrado de cuenta lo
    // eliminó antes de que terminara el `POST`.
    vi.mocked(Employee.create).mockResolvedValue({
      _id: 'e1',
      businessId: 'b1',
      fullName: 'Ana',
    } as never)
    vi.mocked(Business.exists).mockResolvedValue(null as never)

    const response = await POST(post(JSON.stringify({ fullName: 'Ana' })))

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      success: false,
      details: { reason: 'deletion-pending' },
    })
    expect(Employee.deleteOne).toHaveBeenCalledWith({ _id: 'e1' })
    expect(vi.mocked(Employee.create).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(Business.exists).mock.invocationCallOrder[0],
    )
    expect(vi.mocked(Business.exists).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(Employee.deleteOne).mock.invocationCallOrder[0],
    )
  })

  it('si el dueño está marcado para supresión durante el alta, borra el empleado recién creado y responde 409', async () => {
    vi.mocked(Employee.create).mockResolvedValue({
      _id: 'e1',
      businessId: 'b1',
      fullName: 'Ana',
    } as never)
    vi.mocked(userStillExists).mockResolvedValue(false)

    const response = await POST(post(JSON.stringify({ fullName: 'Ana' })))

    expect(response.status).toBe(409)
    expect(Employee.deleteOne).toHaveBeenCalledWith({ _id: 'e1' })
    expect(userStillExists).toHaveBeenCalledWith('u1')
  })
})
