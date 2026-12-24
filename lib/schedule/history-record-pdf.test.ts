import { readFileSync } from 'node:fs'
import fontkit from '@pdf-lib/fontkit'
import { PDFDocument } from 'pdf-lib'
import { PDFDict, PDFName } from 'pdf-lib/cjs/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildHistoryRecordPdf, type HistoryRecordPdfInput } from './history-record-pdf'
import { pageTexts } from './pdf-test-text'

const fontFile = (name: string) => new Uint8Array(readFileSync(`public/fonts/dejavu/${name}`))
const fonts = { regular: fontFile('DejaVuSans.ttf'), bold: fontFile('DejaVuSans-Bold.ttf') }

const base: HistoryRecordPdfInput = {
  fonts,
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

const INSTANTS = { start: '2026-09-10T08:00:00.000Z', end: '2026-09-10T16:00:00.000Z' }
const named = (...names: string[]) => names.map((employee) => ({ employee, ...INSTANTS }))
const NAME_WIDTH = 175 - 8

/** Cada texto dibujado con su posición, por página. */
async function placed(rows: HistoryRecordPdfInput['rows']) {
  const pages = await pageTexts(await buildHistoryRecordPdf({ ...base, rows }))
  return pages.map((page) => [...page.matchAll(/^1 0 0 1 (\S+) (\S+) Tm\n(.*) Tj$/gm)]
    .map(([, x, y, text]) => ({ x: Number(x), y: Number(y), text })))
}

/** Las líneas de la columna del nombre, sin cabecera, notas ni pie. */
const nameLines = (page: Awaited<ReturnType<typeof placed>>[number]) => {
  const header = page.find((item) => item.text === 'Empleado')!
  return page.filter((item) => item.x === header.x && item.y < header.y && item.y > 30)
}

async function widthOf() {
  const pdf = await PDFDocument.create()
  pdf.registerFontkit(fontkit)
  const font = await pdf.embedFont(fonts.regular, { subset: true })
  return (text: string) => font.widthOfTextAtSize(text, 8.5)
}

describe('nombres en el pdf del registro', () => {
  it('conserva letra por letra los nombres latinos, griegos y cirílicos', async () => {
    const names = [
      'Łukasz Nowak', 'Žukasz Nowak', 'Ștefan Țiriac', 'Šárka Œuvre Ÿves',
      'Γιώργος Παπαδόπουλος', 'Олександр Ґалаґан', 'Nguyễn Thị Hằng', "Ján O'Connor-Díaz, Jr. (2.º)",
    ]
    const [page] = await placed(named(...names))
    expect(nameLines(page).map((item) => item.text)).toEqual(names.map((name) => name.normalize('NFC')))
  })

  it('compone en NFC solo para dibujar', async () => {
    const stored = 'Nguyễn Hằng'.normalize('NFD')
    const rows = named(stored)
    const [page] = await placed(rows)
    expect(nameLines(page)[0].text).toBe('Nguyễn Hằng'.normalize('NFC'))
    expect(rows[0].employee).toBe(stored)
  })

  it('trata saltos y tabuladores como espacios', async () => {
    const [page] = await placed(named('Ana\nMaría\tRuiz'))
    expect(nameLines(page).map((item) => item.text)).toEqual(['Ana María Ruiz'])
  })

  it.each([
    ['con espacios', `${'Maximiliano Fernández de Córdoba '.repeat(4)}`.slice(0, 112) + ' sufijoZ', ' '],
    ['sin espacios', `${'Wolfeschlegelsteinhausen'.repeat(5)}`.slice(0, 113) + 'sufijoZ', ''],
  ])('un nombre de 120 caracteres %s ocupa varias líneas sin perder ninguno', async (_, name, separator) => {
    expect(name).toHaveLength(120)
    const [page] = await placed(named(name, 'Siguiente Fila'))
    const lines = nameLines(page)
    const long = lines.slice(0, -1)
    const next = lines[lines.length - 1]
    const width = await widthOf()

    expect(long.length).toBeGreaterThan(1)
    expect(long.map((item) => item.text).join(separator)).toBe(name)
    expect(next.text).toBe('Siguiente Fila')
    for (const item of long) expect(width(item.text)).toBeLessThanOrEqual(NAME_WIDTH)
    // La fila crece: la siguiente empieza debajo de la última línea, y las horas van arriba.
    for (let index = 1; index < long.length; index += 1) expect(long[index - 1].y - long[index].y).toBeGreaterThanOrEqual(10)
    expect(long[long.length - 1].y - next.y).toBeGreaterThanOrEqual(18)
    const times = page.filter((item) => item.text === 'jue 10 sep 2026 10:00' || item.text === 'jue 10 sep 2026 18:00')
    expect(times.map((item) => item.y)).toEqual([long[0].y, long[0].y, next.y, next.y])
  })

  it('parte una palabra larga de letras acentuadas descompuestas sin perder ninguna', async () => {
    const name = 'e\u0301n\u0303'.repeat(40)
    const [page] = await placed(named(name))
    const lines = nameLines(page).map((item) => item.text)
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.join('')).toBe('éñ'.repeat(40))
  })

  it('una fila larga no se parte entre dos páginas y repite la cabecera', async () => {
    const rows = named(...Array.from({ length: 80 }, (_, index) =>
      `inicio${index} ${'Fernández de Córdoba '.repeat(index % 4 + 1)}fin${index}`))
    const pages = await placed(rows)

    expect(pages.length).toBeGreaterThan(2)
    for (const page of pages) {
      expect(page.map((item) => item.text)).toEqual(expect.arrayContaining(['Empleado', 'Inicio', 'Fin']))
      for (const item of nameLines(page)) expect(item.y).toBeGreaterThanOrEqual(40)
    }
    const perPage = pages.map((page) => nameLines(page).map((item) => item.text).join(' '))
    expect(perPage.join(' ')).toBe(rows.map((row) => row.employee).join(' '))
    rows.forEach((_, index) => {
      expect(perPage.findIndex((text) => new RegExp(`\\binicio${index}\\b`).test(text)))
        .toBe(perPage.findIndex((text) => new RegExp(`\\bfin${index}\\b`).test(text)))
    })
  })

  it.each([
    ['árabe', 'محمد علي'],
    ['hebreo', 'דוד לוי'],
    ['chino', '王伟'],
    ['armenio', 'Արամ'],
    ['con un carácter sin glifo', 'Ana 🧑'],
    ['con un carácter invisible', 'Ana\u200BRuiz'],
    ['con un control de dirección', 'Ana \u202ERuiz'],
    // Estas marcas no se componen con su letra y pdf-lib no las coloca.
    ['con un carón suelto', 'J\u030Cán Kowalski'],
    ['con un carón suelto en minúscula', 'q\u030C'],
  ])('rechaza el documento entero si un nombre es %s', async (_, name) => {
    await expect(buildHistoryRecordPdf({ ...base, rows: named('Lucía', name) })).rejects.toThrow()
  })

  it('el mismo mes sin la marca suelta sale con todos los nombres', async () => {
    const names = ['Lucía Muñoz', 'Ján Kowalski', 'Łukasz Nowak']
    const [page] = await placed(named(...names))
    expect(nameLines(page).map((item) => item.text)).toEqual(names)
  })

  it('en el nombre del negocio una marca suelta sale como ? y no bloquea', async () => {
    const [page] = await build({ businessName: 'Bar J\u030Can' })
    expect(page[0]).toBe('Bar J?an')
  })

  it('en el nombre del negocio lo que no se puede dibujar sale como ? y no bloquea', async () => {
    const [page] = await build({ businessName: 'Łódź 王 Café' })
    expect(page[0]).toBe('Łódź ? Café')
  })

  it('incrusta solo la fuente propia, recortada a lo que usa', async () => {
    const bytes = await buildHistoryRecordPdf(base)
    const pdf = await PDFDocument.load(bytes)
    const used = pdf.getPages().flatMap((page) =>
      page.node.Resources()!.lookup(PDFName.of('Font'), PDFDict).values()
        .map((ref) => pdf.context.lookup(ref, PDFDict).lookup(PDFName.of('BaseFont'))!.toString()))

    expect(used.length).toBeGreaterThan(0)
    for (const name of used) expect(name).toContain('DejaVuSans')
    expect(bytes.length).toBeLessThan(200_000)
  })

  it('si la fuente no se puede leer no hay documento', async () => {
    const broken = new TextEncoder().encode('<html>no es una fuente</html>')
    await expect(buildHistoryRecordPdf({ ...base, fonts: { regular: broken, bold: fonts.bold } })).rejects.toThrow()
  })
})
