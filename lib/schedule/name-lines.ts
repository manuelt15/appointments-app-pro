/**
 * Un nombre en las líneas que hagan falta, sin perder ni un carácter: por
 * palabras, y una palabra más ancha que la columna se parte sin separar una letra
 * de sus marcas.
 *
 * Componer el texto entero con la fuente es lo caro y con miles de filas no se
 * acaba: primero se suman los anchos de cada letra, medidos una vez, y la medida
 * real solo se pide para lo que según la suma cabe.
 */
export function nameLines(name: string, measure: Measure, max: number): string[] {
  const segmenter = new Intl.Segmenter()
  const lines: string[] = []
  let line: string | undefined

  const letters = (value: string) => Array.from(segmenter.segment(value), (part) => part.segment)
  // La suma no ve las sustituciones de glifos: manda la medida real.
  const fits = (value: string) =>
    letters(value).reduce((width, letter) => width + measure.letter(letter), 0) <= max && measure.text(value) <= max

  for (const word of name.split(' ')) {
    const joined: string = line === undefined ? word : `${line} ${word}`
    if (fits(joined)) {
      line = joined
      continue
    }
    if (line) lines.push(line)

    let pending = letters(word)
    while (pending.length > 1 && !fits(pending.join(''))) {
      let width = 0
      let count = 0
      while (count < pending.length && width + measure.letter(pending[count]) <= max) {
        width += measure.letter(pending[count])
        count += 1
      }
      count = Math.max(count, 1)
      while (count > 1 && measure.text(pending.slice(0, count).join('')) > max) count -= 1
      lines.push(pending.slice(0, count).join(''))
      pending = pending.slice(count)
    }
    line = pending.join('')
  }

  if (line) lines.push(line)
  return lines
}

export interface Measure {
  text: (value: string) => number
  /** Ancho de una letra con sus marcas, que se puede recordar. */
  letter: (value: string) => number
}

export function cachedMeasure(text: Measure['text']): Measure {
  const letters = new Map<string, number>()
  return {
    text,
    letter(value) {
      let width = letters.get(value)
      if (width === undefined) letters.set(value, (width = text(value)))
      return width
    },
  }
}
