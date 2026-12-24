import { PDFDocument } from 'pdf-lib'
import {
  PDFArray, PDFDict, PDFName, PDFRawStream, decodePDFRawStream, type PDFPageLeaf, type PDFRef,
} from 'pdf-lib/cjs/core'

function streamText(stream: PDFRawStream) {
  return Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')
}

/** Mapa código → texto (`ToUnicode`) de cada fuente incrustada de la página. */
function glyphMaps(pdf: PDFDocument, page: PDFPageLeaf) {
  const maps = new Map<string, Map<string, string>>()
  const fonts = page.Resources()?.lookupMaybe(PDFName.of('Font'), PDFDict)
  for (const [name, ref] of fonts?.entries() ?? []) {
    const toUnicode = pdf.context.lookup(ref, PDFDict).lookup(PDFName.of('ToUnicode'))
    if (!(toUnicode instanceof PDFRawStream)) continue
    const map = new Map<string, string>()
    for (const [, block] of streamText(toUnicode).matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const [, code, value] of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
        map.set(code.toUpperCase(), Buffer.from(value, 'hex').swap16().toString('utf16le'))
      }
    }
    maps.set(name.asString(), map)
  }
  return maps
}

/**
 * Texto dibujado en cada página, para los tests. Resuelve y descomprime los
 * streams de contenido y convierte las cadenas en hexadecimal: la fuente estándar
 * codifica un byte por carácter (WinAnsi); una incrustada, un código de dos bytes
 * por glifo que se traduce con su `ToUnicode`.
 */
export async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const pdf = await PDFDocument.load(bytes)
  return pdf.getPages().map((page) => {
    const contents = page.node.Contents()
    const entries = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : []
    const maps = glyphMaps(pdf, page.node)
    let map: Map<string, string> | undefined
    return entries
      .map((entry) => pdf.context.lookup(entry as PDFRef))
      .filter((stream) => stream instanceof PDFRawStream)
      .map((stream) => streamText(stream as PDFRawStream))
      .map((raw) => raw.replace(
        /(\/[^\s/<>]+) [\d.]+ Tf|<([0-9A-Fa-f]+)>/g,
        (match, font: string | undefined, hex: string | undefined) => {
          if (font) {
            map = maps.get(font)
            return match
          }
          if (!map) return Buffer.from(hex!, 'hex').toString('latin1')
          return hex!.match(/.{4}/g)!.map((code) => map!.get(code.toUpperCase()) ?? '\uFFFD').join('')
        },
      ))
      .join('\n')
  })
}
