import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildHistoryRecordPdf, type HistoryRecordPdfInput } from './history-record-pdf'
import { pageTexts } from './pdf-test-text'

const base: HistoryRecordPdfInput = {
  locale: 'es',
  businessName: 'Shift SL',
  monthLabel: 'septiembre 2026',
  timeZone: 'Europe/Madrid',
  rows: [{ employee: 'Lucía Muñoz', start: '2026-09-30T20:00:00.000Z', end: '2026-10-01T04:00:00.000Z' }],
}

/** Solo lo que se lee en la página, en el orden en que se dibuja. */
function drawn(page: string) {
  return [...page.matchAll(/^(.*) Tj$/gm)].map((match) => match[1])
}

const build = async (input: Partial<HistoryRecordPdfInput> = {}) =>
  (await pageTexts(await buildHistoryRecordPdf({ ...base, ...input }))).map(drawn)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-24T12:00:00.000Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('pdf del registro de jornada', () => {
  it('dibuja cabecera, notas, tres columnas y el intervalo entero en la zona del negocio', async () => {
    const pages = await build()
    expect(pages).toEqual([[
      'Shift SL',
      'Registro de jornada - septiembre 2026',
      'Cada intervalo es el que se guardó al cerrar el turno. Las correcciones posteriores no aparecen aquí.',
      'Puede incluir ausencias: este registro no guarda el tipo de turno y por eso no suma horas.',
      'Los turnos se cierran una vez al día: los que han terminado hoy pueden no aparecer todavía.',
      'Intervalos registrados',
      'Empleado',
      'Inicio',
      'Fin',
      'Lucía Muñoz',
      'mié 30 sep 2026 22:00',
      'jue 1 oct 2026 06:00',
      'Generado el 24 dic 2026 13:00',
      '1 / 1',
    ]])
  })

  it('sale en inglés con la sesión en inglés', async () => {
    const [page] = await build({ locale: 'en', monthLabel: 'September 2026' })
    expect(page).toEqual(expect.arrayContaining([
      'Working-time record - September 2026',
      'Each interval is the one saved when the shift was closed. Later corrections do not appear here.',
      'It may include absences: this record does not store the shift type, so it does not add up hours.',
      'Shifts are closed once a day: those that ended today may not appear yet.',
      'Recorded intervals',
      'Employee',
      'Start',
      'End',
      'Wed 30 Sep 2026 22:00',
      'Thu 1 Oct 2026 06:00',
    ]))
  })

  it.each([
    ['octubre', '2026-10-24T22:00:00.000Z', '2026-10-25T05:00:00.000Z', 'dom 25 oct 2026 00:00', 'dom 25 oct 2026 06:00'],
    ['marzo', '2026-03-28T23:00:00.000Z', '2026-03-29T04:00:00.000Z', 'dom 29 mar 2026 00:00', 'dom 29 mar 2026 06:00'],
  ])('respeta el cambio de hora de %s', async (_, start, end, startText, endText) => {
    const [page] = await build({ rows: [{ employee: 'Ana', start, end }] })
    expect(page).toContain(startText)
    expect(page).toContain(endText)
  })

  it('pagina repitiendo la cabecera de la tabla, con fecha y número en cada página, sin perder filas', async () => {
    const rows = Array.from({ length: 120 }, (_, index) => ({
      employee: `Persona ${index}`,
      start: '2026-09-10T08:00:00.000Z',
      end: '2026-09-10T16:00:00.000Z',
    }))
    const pages = await build({ rows })

    expect(pages.length).toBeGreaterThan(2)
    pages.forEach((page, index) => {
      expect(page).toEqual(expect.arrayContaining([
        'Empleado', 'Inicio', 'Fin', 'Generado el 24 dic 2026 13:00', `${index + 1} / ${pages.length}`,
      ]))
    })
    expect(pages.flat().filter((text) => text.startsWith('Persona '))).toEqual(rows.map((row) => row.employee))
  })
})
