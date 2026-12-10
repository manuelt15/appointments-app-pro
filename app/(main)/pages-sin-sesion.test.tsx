import { beforeEach, describe, expect, it, vi } from 'vitest'

const redirect = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`)
})
const connectDB = vi.fn()

vi.mock('next/navigation', () => ({ redirect }))
vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }))
vi.mock('@/lib/i18n', () => ({ getLocale: vi.fn(async () => 'es'), t: (_l: string, k: string) => k }))
vi.mock('@/lib/mongodb/client', () => ({ connectDB }))

// Cuenta borrada con token aún firmado: la página no debe llegar a la base de datos
// ni desreferenciar una sesión nula; vuelve al login por la ruta que limpia la cookie.
describe('páginas del área privada sin sesión', () => {
  beforeEach(() => {
    redirect.mockClear()
    connectDB.mockClear()
  })

  for (const [nombre, ruta] of [
    ['dashboard', './dashboard/page'],
    ['home', './home/page'],
    ['history', './history/page'],
  ] as const) {
    it(`${nombre} redirige a /api/session/expired sin lanzar un TypeError`, async () => {
      const mod = await import(ruta)
      await expect(mod.default()).rejects.toThrow('NEXT_REDIRECT:/api/session/expired')
      expect(connectDB).not.toHaveBeenCalled()
    })
  }
})
