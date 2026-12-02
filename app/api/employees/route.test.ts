import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { resolveAuth } from '@/lib/api/auth'
import { Employee } from '@/lib/mongodb/models/Employee'
import { POST } from './route'

vi.mock('@/lib/api/auth', () => ({ resolveAuth: vi.fn() }))
vi.mock('@/lib/mongodb/client', () => ({ connectDB: vi.fn(async () => undefined) }))
vi.mock('@/lib/mongodb/models/Employee', () => ({ Employee: { create: vi.fn() } }))

const post = (body: string) =>
  new NextRequest('http://localhost/api/employees', { method: 'POST', body })

describe('POST /api/employees', () => {
  beforeEach(() => {
    vi.mocked(resolveAuth).mockReset()
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', authType: 'session' })
    vi.mocked(Employee.create).mockReset()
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
