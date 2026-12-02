import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { resolveAuth } from '@/lib/api/auth'
import { ApiKey } from '@/lib/mongodb/models/ApiKey'
import { DELETE } from './route'

vi.mock('@/lib/api/auth', () => ({ resolveAuth: vi.fn() }))
vi.mock('@/lib/mongodb/client', () => ({ connectDB: vi.fn(async () => undefined) }))
vi.mock('@/lib/mongodb/models/ApiKey', () => ({ ApiKey: { findOneAndDelete: vi.fn() } }))

const request = () => new NextRequest('http://localhost/api/api-keys/key-1', { method: 'DELETE' })

const KEY_ID = '507f1f77bcf86cd799439021'
const FOREIGN_KEY_ID = '507f1f77bcf86cd799439022'
const MISSING_KEY_ID = '507f1f77bcf86cd799439023'

const context = (id: string) => ({ params: Promise.resolve({ id }) }) as never

describe('DELETE /api/api-keys/[id]', () => {
  beforeEach(() => {
    vi.mocked(resolveAuth).mockReset()
    vi.mocked(ApiKey.findOneAndDelete).mockReset()
  })

  it('borra solo dentro del negocio que llama', async () => {
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', userId: 'u1', authType: 'session' })
    vi.mocked(ApiKey.findOneAndDelete).mockResolvedValue({ _id: KEY_ID } as never)

    const response = await DELETE(request(), context(KEY_ID))

    expect(response.status).toBe(200)
    expect(ApiKey.findOneAndDelete).toHaveBeenCalledWith({ _id: KEY_ID, businessId: 'b1' })
  })

  it('devuelve 404 sin decir si la clave existe en otro negocio', async () => {
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', userId: 'u1', authType: 'session' })
    vi.mocked(ApiKey.findOneAndDelete).mockResolvedValue(null)

    const foreign = await DELETE(request(), context(FOREIGN_KEY_ID))

    // La clave es de otro negocio, asi que el filtro no la encuentra: misma
    // respuesta que para un id que no existe en ningun sitio.
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', userId: 'u1', authType: 'session' })
    const missing = await DELETE(request(), context(MISSING_KEY_ID))

    expect(foreign.status).toBe(404)
    expect(missing.status).toBe(404)
    expect(await foreign.json()).toEqual(await missing.json())
  })

  it('un id mal formado responde 404 sin llegar a Mongo', async () => {
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', userId: 'u1', authType: 'session' })

    for (const id of ['key-1', 'no-es-un-objectid', '507f1f77bcf86cd79943902']) {
      const response = await DELETE(request(), context(id))

      expect(response.status, id).toBe(404)
    }
    expect(ApiKey.findOneAndDelete).not.toHaveBeenCalled()
  })

  it('una clave API no puede revocar claves', async () => {
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', authType: 'api_key' })

    const response = await DELETE(request(), context(KEY_ID))

    expect(response.status).toBe(403)
    expect(ApiKey.findOneAndDelete).not.toHaveBeenCalled()
  })
})
