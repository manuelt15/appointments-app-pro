import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderInLocale } from '@/lib/i18n/test-locale'
import NewBusinessPage from './page'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('next-auth/react', () => ({ signOut: vi.fn(), signIn: vi.fn() }))

describe('/business/new', () => {
  it('ofrece el mismo borrado de cuenta fuera del formulario de alta', () => {
    const html = renderInLocale('es', createElement(NewBusinessPage))
    const afterBusinessForm = html.split('</form>')[1]
    expect(afterBusinessForm).toContain('aria-labelledby="delete-account-title"')
    expect(afterBusinessForm).toContain('Borrar la cuenta')
  })
})
