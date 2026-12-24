import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib'

/** Primitivas de dibujo que comparten los PDF del historial y del registro de jornada. */
export const PAGE = { width: 595, height: 842 } // A4 portrait
export const MARGIN = 40
export const ROW_HEIGHT = 18
const TEXT_SIZE = 8.5

const INK = rgb(0.09, 0.09, 0.09)
export const SOFT = rgb(0.45, 0.45, 0.45)
export const LINE = rgb(0.88, 0.88, 0.88)

export const LINE_HEIGHT = 11

/** Fuentes del documento y cómo dejar un texto en lo que saben dibujar. */
export interface SheetFonts {
  font: PDFFont
  bold: PDFFont
  clean: (text: string, font: PDFFont) => string
}

async function standardFonts(pdf: PDFDocument): Promise<SheetFonts> {
  return {
    font: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
    clean: encodable,
  }
}

export interface Column {
  label: string
  width: number
  align?: 'right'
}

function hexToRgb(hex: string) {
  const clean = hex.replace('#', '')
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean
  const value = Number.parseInt(full, 16)
  if (Number.isNaN(value) || full.length !== 6) return rgb(0.4, 0.4, 0.4)
  return rgb(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255)
}

/** Standard fonts only encode WinAnsi; anything else (emoji, CJK) would make pdf-lib throw. */
function encodable(text: string) {
  return text.replace(/[^\x20-\x7E -ÿ–—‘’“”…€]/g, '?')
}

function fit(value: string, font: PDFFont, size: number, width: number) {
  if (font.widthOfTextAtSize(value, size) <= width) return value
  while (value.length > 1 && font.widthOfTextAtSize(`${value}…`, size) > width) value = value.slice(0, -1)
  return `${value}…`
}

/** Documento A4 con un cursor que baja por la página. */
export async function createSheet(embedFonts: (pdf: PDFDocument) => Promise<SheetFonts> = standardFonts) {
  const pdf = await PDFDocument.create()
  const { font, bold, clean } = await embedFonts(pdf)
  const contentWidth = PAGE.width - MARGIN * 2

  let page: PDFPage = pdf.addPage([PAGE.width, PAGE.height])
  let cursor = PAGE.height - MARGIN

  function newPage() {
    page = pdf.addPage([PAGE.width, PAGE.height])
    cursor = PAGE.height - MARGIN
  }

  function text(value: string, x: number, y: number, options: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb>; width?: number; align?: 'right' } = {}) {
    const size = options.size ?? TEXT_SIZE
    const usedFont = options.font ?? font
    const drawable = clean(value, usedFont)
    const content = options.width ? fit(drawable, usedFont, size, options.width) : drawable
    const left = options.align === 'right' && options.width
      ? x + options.width - usedFont.widthOfTextAtSize(content, size)
      : x
    page.drawText(content, { x: left, y, size, font: usedFont, color: options.color ?? INK })
  }

  function rule(y: number, thickness = 0.5) {
    page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE.width - MARGIN, y }, thickness, color: LINE })
  }

  function heading(title: string) {
    if (cursor - 40 < MARGIN) newPage()
    else cursor -= 22
    text(title, MARGIN, cursor, { size: 11, font: bold })
    cursor -= 14
  }

  /** Una celda en varias líneas ya viene ajustada a su columna: no se recorta. */
  function table(columns: Column[], rows: (string | string[])[][], dots?: string[]) {
    function header() {
      let x = MARGIN
      for (const column of columns) {
        text(column.label, x + 4, cursor - 12, { size: 7.5, color: SOFT, width: column.width - 8, align: column.align })
        x += column.width
      }
      cursor -= ROW_HEIGHT
      rule(cursor, 0.8)
    }

    header()
    rows.forEach((row, rowIndex) => {
      const lineCount = Math.max(...row.map((cell) => (Array.isArray(cell) ? cell.length : 1)))
      const height = ROW_HEIGHT + (lineCount - 1) * LINE_HEIGHT
      if (cursor - height < MARGIN) {
        newPage()
        header()
      }
      let x = MARGIN
      row.forEach((cell, index) => {
        const column = columns[index]
        const dot = index === 0 && dots?.[rowIndex]
        if (dot) page.drawCircle({ x: x + 7, y: cursor - 9.5, size: 2.8, color: hexToRgb(dot) })
        const offset = dot ? 14 : 4
        if (Array.isArray(cell)) {
          cell.forEach((line, lineIndex) => text(line, x + offset, cursor - 12 - lineIndex * LINE_HEIGHT))
        } else {
          text(cell, x + offset, cursor - 12, { width: column.width - offset - 4, align: column.align })
        }
        x += column.width
      })
      cursor -= height
      rule(cursor)
    })
  }

  /** Pie con la fecha de generación y el número en todas las páginas, y guardado. */
  function save(generated: string) {
    const pages = pdf.getPages()
    pages.forEach((current, index) => {
      current.drawText(generated, { x: MARGIN, y: MARGIN - 18, size: 7.5, font, color: SOFT })
      const label = `${index + 1} / ${pages.length}`
      current.drawText(label, {
        x: PAGE.width - MARGIN - font.widthOfTextAtSize(label, 7.5), y: MARGIN - 18, size: 7.5, font, color: SOFT,
      })
    })
    return pdf.save()
  }

  return {
    font,
    bold,
    contentWidth,
    text,
    heading,
    table,
    save,
    get page() {
      return page
    },
    get cursor() {
      return cursor
    },
    /** Baja el cursor. */
    advance(height: number) {
      cursor -= height
    },
  }
}
