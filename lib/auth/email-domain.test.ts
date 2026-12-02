import { beforeEach, describe, expect, it, vi } from 'vitest'

const resolveMx = vi.fn()
const resolve4 = vi.fn()
const resolve6 = vi.fn()

vi.mock('node:dns/promises', () => ({ resolveMx, resolve4, resolve6 }))

const { domainCanReceiveMail, resetDomainCache } = await import('./email-domain')

function errorConCodigo(code: string) {
  return Object.assign(new Error(code), { code })
}

describe('domainCanReceiveMail', () => {
  beforeEach(() => {
    resolveMx.mockReset()
    resolve4.mockReset()
    resolve6.mockReset()
    resetDomainCache()
  })

  it('acepta un dominio con MX', async () => {
    resolveMx.mockResolvedValue([{ exchange: 'mx.example.com', priority: 10 }])

    expect(await domainCanReceiveMail('ana@example.com')).toBe(true)
    expect(resolve4).not.toHaveBeenCalled()
  })

  it('acepta un dominio sin MX pero con direccion, que es lo que hace un proveedor pequeno', async () => {
    resolveMx.mockRejectedValue(errorConCodigo('ENODATA'))
    resolve4.mockResolvedValue(['93.184.216.34'])
    resolve6.mockResolvedValue([])

    expect(await domainCanReceiveMail('ana@pequeno.es')).toBe(true)
  })

  it('rechaza un dominio que no existe', async () => {
    resolveMx.mockRejectedValue(errorConCodigo('ENOTFOUND'))
    resolve4.mockRejectedValue(errorConCodigo('ENOTFOUND'))
    resolve6.mockRejectedValue(errorConCodigo('ENOTFOUND'))

    expect(await domainCanReceiveMail('ana@no-existe-esto-seguro.invalid')).toBe(false)
  })

  it('deja pasar cuando el resolver falla por red, porque no es culpa de quien se registra', async () => {
    resolveMx.mockRejectedValue(errorConCodigo('ETIMEOUT'))

    expect(await domainCanReceiveMail('ana@example.com')).toBe(true)
  })

  it('no consulta dos veces el mismo dominio', async () => {
    resolveMx.mockResolvedValue([{ exchange: 'mx.example.com', priority: 10 }])

    await domainCanReceiveMail('ana@example.com')
    await domainCanReceiveMail('otra@example.com')

    expect(resolveMx).toHaveBeenCalledTimes(1)
  })
})
