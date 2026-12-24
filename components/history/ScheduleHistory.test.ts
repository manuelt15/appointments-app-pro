import { createElement } from 'react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderInLocale } from '@/lib/i18n/test-locale'
import { t } from '@/lib/i18n/translate'
import ScheduleHistory from './ScheduleHistory'

// Sin DOM no corren los efectos: el fallo de carga se fuerza en el unico estado
// que nace como cadena vacia, el del error.
const forced = vi.hoisted(() => ({ loadError: '' }))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState: (initial: unknown) => actual.useState(initial === '' && forced.loadError ? forced.loadError : initial),
  }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => createElement('a', { href }, children),
}))

const HINT = '«Descargar PDF» usa los turnos tal como están ahora. El registro de jornada conserva el empleado y el horario con los que se cerró cada turno, y no aplica los filtros.'

const render = () => renderInLocale('es', createElement(ScheduleHistory, {
  businessName: 'Shift SL',
  timeZone: 'Europe/Madrid',
  employees: [],
  currentYear: 2026,
  currentMonth: 8,
}))

const button = (html: string, label: string) =>
  (html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? []).find((candidate) => candidate.includes(label))

beforeEach(() => {
  forced.loadError = ''
})

describe('botón del registro de jornada en el historial', () => {
  it('está disponible mientras los turnos cargan, con su línea de ayuda debajo', () => {
    const html = render()
    const record = button(html, 'Registro de jornada')

    expect(record).toBeDefined()
    expect(record).not.toMatch(/\sdisabled=""/)
    expect(record).toContain('data-variant="outline"')
    expect(record).toContain('data-size="sm"')
    expect(button(html, 'Descargar PDF')).toMatch(/\sdisabled=""/)
    expect(html).toContain(HINT)
    expect(html.indexOf(HINT)).toBeGreaterThan(html.indexOf(record!))
  })

  it('sigue disponible si la carga de turnos ha fallado', () => {
    forced.loadError = 'No se ha podido cargar el historial.'
    const html = render()

    expect(html).toContain('role="alert"')
    expect(button(html, 'Registro de jornada')).toBeDefined()
    expect(button(html, 'Registro de jornada')).not.toMatch(/\sdisabled=""/)
    expect(html).toContain(HINT)
  })

  it('la fila de botones puede partirse en pantallas estrechas', () => {
    const html = render()
    const row = html.slice(0, html.indexOf(button(html, 'Descargar PDF')!))
    const opening = row.slice(row.lastIndexOf('<div'))

    expect(opening).toContain('flex-wrap')
  })
})

describe('texto de Ajustes sobre el registro', () => {
  it.each([
    ['es', 'El registro de jornada tiene que estar a disposición de tu plantilla y de la Inspección de Trabajo. Al borrar la cuenta desaparece de aquí, así que descárgalo antes: en Historial, mes a mes, con el botón «Registro de jornada». Los turnos terminados hoy pueden no aparecer hasta mañana.'],
    ['en', 'The working-time record has to stay available to your staff and to the Labour Inspectorate. It disappears from here when you delete the account, so download it first: in History, month by month, with the “Working-time record” button. Shifts that ended today may not appear until tomorrow.'],
  ] as const)('en %s dice qué descarga usar', (locale, text) => {
    expect(t(locale, 'settings.account.recordBody')).toBe(text)
  })
})
