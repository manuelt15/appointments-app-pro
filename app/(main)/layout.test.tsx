import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  connectDB: vi.fn(),
  businessFindOne: vi.fn(),
  userBusinessId: vi.fn(),
  redirect: vi.fn(),
}))

vi.mock('@/auth', () => ({ auth: mocks.auth }))
vi.mock('@/lib/mongodb/client', () => ({ connectDB: mocks.connectDB }))
vi.mock('@/lib/mongodb/models/Business', () => ({ Business: { findOne: mocks.businessFindOne } }))
vi.mock('@/lib/account/user-record', () => ({ userBusinessId: mocks.userBusinessId }))
vi.mock('@/components/layout/Sidebar', () => ({
  default: ({ business }: { business: { name: string } }) => createElement('nav', null, `sidebar:${business.name}`),
}))
vi.mock('./settings/delete-account', () => ({
  DeleteAccountSection: () => createElement('p', null, 'pantalla-de-borrado'),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  redirect: (path: string) => {
    mocks.redirect(path)
    throw new Error('NEXT_REDIRECT')
  },
}))
vi.mock('next-auth/react', () => ({ signOut: vi.fn() }))
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) =>
    createElement('a', { href }, children),
}))

import MainLayout from './layout'
import { renderInLocale } from '@/lib/i18n/test-locale'

const OWNER = '65a1b2c3d4e5f6071829ab01'
const CHILDREN = createElement('p', null, 'contenido')

function businessReturns(value: unknown) {
  mocks.businessFindOne.mockReturnValue({ select: () => ({ lean: async () => value }) })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ user: { id: OWNER } })
  mocks.connectDB.mockResolvedValue(undefined)
  mocks.userBusinessId.mockResolvedValue(null)
})

describe('armazón del área privada', () => {
  it('sin identidad manda a la puerta que borra la cookie muerta', async () => {
    // Con un token firmado pero sin usuario detrás, el proxy devuelve `/login` a
    // `/home` y este layout a `/login`: un bucle. Esa ruta borra la cookie y
    // aterriza en `/login`, así que la llamada es la que rompe el bucle.
    mocks.auth.mockResolvedValue(null)

    await expect(MainLayout({ children: CHILDREN })).rejects.toThrow('NEXT_REDIRECT')

    expect(mocks.redirect).toHaveBeenCalledWith('/api/session/expired')
  })

  it('sin negocio y sin negocio anotado manda al alta, como siempre', async () => {
    businessReturns(null)

    await expect(MainLayout({ children: CHILDREN })).rejects.toThrow('NEXT_REDIRECT')

    expect(mocks.redirect).toHaveBeenCalledWith('/business/new')
  })

  it('con el negocio borrado no manda al alta: da la pantalla para cerrar la cuenta', async () => {
    // Huérfana: el negocio existió y ya no está. Ofrecer el alta dejaría los
    // datos viejos colgando y al usuario sin forma de terminar el borrado.
    businessReturns(null)
    mocks.userBusinessId.mockResolvedValue('65a1b2c3d4e5f6071829ab99')

    const html = renderInLocale('es', await MainLayout({ children: CHILDREN }))

    expect(mocks.redirect).not.toHaveBeenCalled()
    expect(html).toContain('pantalla-de-borrado')
  })

  it('la pantalla de la cuenta huérfana deja salir: armazón, cerrar sesión y un enlace fuera', async () => {
    // Quien no quiera borrar —o a quien el borrado le falle— no puede quedarse
    // encerrado aquí: la pantalla va dentro del armazón de siempre, con cerrar
    // sesión a la vista y un enlace a una página que no exige negocio.
    businessReturns(null)
    mocks.userBusinessId.mockResolvedValue('65a1b2c3d4e5f6071829ab99')

    const html = renderInLocale('es', await MainLayout({ children: CHILDREN }))

    expect(html).toContain('id="main-content"')
    expect(html).toContain('href="#main-content"')
    expect(html).toContain('Cerrar sesión')
    expect(html).toContain('href="/privacy"')
  })

  it('con negocio monta el armazón de siempre, sin consultar la cuenta', async () => {
    businessReturns({ _id: { toString: () => 'abc' }, name: 'Bar Pepe' })

    const html = renderToStaticMarkup(await MainLayout({ children: CHILDREN }))

    expect(html).toContain('sidebar:Bar Pepe')
    expect(html).toContain('contenido')
    expect(mocks.userBusinessId).not.toHaveBeenCalled()
  })
})
