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

  /** Las dos horas de la única fila, tal como quedan dibujadas. */
  const interval = async (start: string, end: string, input: Partial<HistoryRecordPdfInput> = {}) => {
    const [page] = await build({ ...input, rows: [{ employee: 'Ana', start, end }] })
    const name = page.indexOf('Ana')
    return page.slice(name + 1, name + 3)
  }

  // En Nueva York el 8 de marzo las 02:xx no existen: el navegador no puede moverlas.
  it('no pasa la hora del negocio por el reloj de la máquina', async () => {
    expect(await interval('2026-03-08T01:15:00.000Z', '2026-03-08T01:45:00.000Z'))
      .toEqual(['dom 8 mar 2026 02:15', 'dom 8 mar 2026 02:45'])
  })

  it('distingue las dos horas repetidas de octubre por su desfase', async () => {
    expect(await interval('2026-10-25T00:45:00.000Z', '2026-10-25T01:15:00.000Z'))
      .toEqual(['dom 25 oct 2026 02:45 (UTC+02:00)', 'dom 25 oct 2026 02:15 (UTC+01:00)'])
    expect(await interval('2026-10-25T00:45:00.000Z', '2026-10-25T01:15:00.000Z', { locale: 'en' }))
      .toEqual(['Sun 25 Oct 2026 02:45 (UTC+02:00)', 'Sun 25 Oct 2026 02:15 (UTC+01:00)'])
  })

  it.each([
    ['justo antes y justo después', '2026-10-24T23:59:00.000Z', '2026-10-25T02:00:00.000Z', 'dom 25 oct 2026 01:59', 'dom 25 oct 2026 03:00'],
    ['primera y última repetida', '2026-10-25T00:00:00.000Z', '2026-10-25T01:59:00.000Z', 'dom 25 oct 2026 02:00 (UTC+02:00)', 'dom 25 oct 2026 02:59 (UTC+01:00)'],
  ])('marca solo la franja repetida: %s', async (_, start, end, startText, endText) => {
    expect(await interval(start, end)).toEqual([startText, endText])
  })

  it('en una zona sin cambio de hora nunca añade desfase', async () => {
    expect(await interval('2026-10-25T00:45:00.000Z', '2026-10-25T01:15:00.000Z', { timeZone: 'Asia/Kolkata' }))
      .toEqual(['dom 25 oct 2026 06:15', 'dom 25 oct 2026 06:45'])
  })

  it('sirve para un cambio de media hora', async () => {
    const timeZone = 'Australia/Lord_Howe'
    expect(await interval('2026-04-04T14:45:00.000Z', '2026-04-04T15:15:00.000Z', { timeZone }))
      .toEqual(['dom 5 abr 2026 01:45 (UTC+11:00)', 'dom 5 abr 2026 01:45 (UTC+10:30)'])
    expect(await interval('2026-04-04T14:15:00.000Z', '2026-04-04T15:30:00.000Z', { timeZone }))
      .toEqual(['dom 5 abr 2026 01:15', 'dom 5 abr 2026 02:00'])
  })

  it('el texto más ancho cabe entero en su columna', async () => {
    expect(await interval('2022-09-21T18:30:00.000Z', '2022-09-21T19:30:00.000Z', { locale: 'en', timeZone: 'Asia/Tehran' }))
      .toEqual(['Wed 21 Sep 2022 23:00 (UTC+04:30)', 'Wed 21 Sep 2022 23:00 (UTC+03:30)'])
  })

  it.each([
    ['2026-10-25T00:30:00.000Z', 'Generado el 25 oct 2026 02:30 (UTC+02:00)'],
    ['2026-03-08T01:15:00.000Z', 'Generado el 8 mar 2026 02:15'],
  ])('la fecha de generación sigue las mismas reglas (%s)', async (now, text) => {
    vi.setSystemTime(new Date(now))
    const [page] = await build()
    expect(page).toContain(text)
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
