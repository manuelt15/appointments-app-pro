import { describe, expect, it } from 'vitest'
import { matchesBusinessName } from './confirmation'

describe('matchesBusinessName', () => {
  it('acepta el nombre exacto', () => {
    expect(matchesBusinessName('Bar Pepe', 'Bar Pepe')).toBe(true)
  })

  it('recorta espacios al principio y al final de lo escrito y del nombre', () => {
    expect(matchesBusinessName('  Bar Pepe ', '   Bar Pepe  ')).toBe(true)
  })

  it('distingue mayusculas: no se normaliza nada mas', () => {
    expect(matchesBusinessName('Bar Pepe', 'bar pepe')).toBe(false)
    expect(matchesBusinessName('Bar Pepe', 'BAR PEPE')).toBe(false)
  })

  it('rechaza un nombre a medias o con algo de mas', () => {
    expect(matchesBusinessName('Bar Pepe', 'Bar')).toBe(false)
    expect(matchesBusinessName('Bar Pepe', 'Bar Pepe 2')).toBe(false)
    expect(matchesBusinessName('Bar Pepe', '')).toBe(false)
    expect(matchesBusinessName('Bar Pepe', '   ')).toBe(false)
  })

  it('no deja borrar nada cuando el negocio no tiene nombre', () => {
    expect(matchesBusinessName('', '')).toBe(false)
    expect(matchesBusinessName('   ', '   ')).toBe(false)
  })
})
