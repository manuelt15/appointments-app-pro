import fontkit from '@pdf-lib/fontkit'
import type { PDFDocument, PDFFont } from 'pdf-lib'
import type { SheetFonts } from './pdf-sheet'

/** Los TTF de `public/fonts/dejavu/`. */
export interface RecordFontFiles {
  regular: Uint8Array
  bold: Uint8Array
}

/**
 * Escrituras que se dibujan bien de izquierda a derecha y carácter a carácter.
 * Árabe, hebreo, chino y demás quedan fuera aunque la fuente tenga algún glifo.
 */
const SUPPORTED_SCRIPT = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]$/u
/** Controles y marcas de formato: dos nombres distintos se verían iguales. */
const INVISIBLE = /^[\p{Cc}\p{Cf}]$/u

const glyphSets = new WeakMap<PDFFont, Set<number>>()

/**
 * Marcas que la composición NFC deja sueltas. pdf-lib escribe los glifos sin las
 * posiciones que calcula la fuente, así que la marca se pinta fuera de su sitio y
 * el nombre puede leerse como otro.
 */
const LOOSE_MARK = /^\p{M}$/u

/**
 * Recibe cada carácter de un texto ya compuesto en NFC. Sin glifo, `drawText`
 * pinta un cuadro y no avisa: hay que preguntar a la fuente. Con glifo, una marca
 * suelta tampoco vale.
 */
export function canDraw(character: string, font: PDFFont) {
  let glyphs = glyphSets.get(font)
  if (!glyphs) glyphSets.set(font, (glyphs = new Set(font.getCharacterSet())))
  return SUPPORTED_SCRIPT.test(character) && !INVISIBLE.test(character) && !LOOSE_MARK.test(character)
    && glyphs.has(character.codePointAt(0)!)
}

/** Compone en NFC para dibujar y deja `?` en lo que no se puede. */
function clean(text: string, font: PDFFont) {
  return Array.from(text.normalize('NFC').replace(/\s/g, ' '), (c) => (canDraw(c, font) ? c : '?')).join('')
}

export function embedRecordFonts(files: RecordFontFiles) {
  return async (pdf: PDFDocument): Promise<SheetFonts> => {
    pdf.registerFontkit(fontkit)
    return {
      font: await pdf.embedFont(files.regular, { subset: true }),
      bold: await pdf.embedFont(files.bold, { subset: true }),
      clean,
    }
  }
}
