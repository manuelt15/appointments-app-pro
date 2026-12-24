import { describe, expect, it } from 'vitest'
import { nameLines, type Measure } from './name-lines'

const graphemes = (value: string) => Array.from(new Intl.Segmenter().segment(value)).length

describe('partir un nombre en líneas', () => {
  it('no separa una letra de sus marcas aunque la marca suelta también ocupe', () => {
    // J con caron no existe compuesta: siempre son dos caracteres.
    const letter = 'J\u030C'
    const measure: Measure = { text: graphemes, letter: graphemes }

    expect(nameLines(letter.repeat(4), measure, 3)).toEqual([letter.repeat(3), letter])
  })
})
