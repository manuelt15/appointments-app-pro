import { describe, expect, it } from 'vitest'
import { scrollSelectedIntoView } from './date-time-picker'

const LIST_HEIGHT = 256 // max-h-64 del contenedor de horas
const SLOT_HEIGHT = 30

/** Doble del contenedor de horas: la lista de 48 botones y su scroll. */
function fakeList(selectedSlot: number | null, height = LIST_HEIGHT) {
  const queried: string[] = []
  const list = {
    clientHeight: height,
    scrollTop: 0,
    querySelector(selector: string) {
      queried.push(selector)
      return selectedSlot === null ? null : { offsetTop: selectedSlot * SLOT_HEIGHT, offsetHeight: SLOT_HEIGHT }
    },
  }
  return { list: list as unknown as HTMLElement, element: list, queried }
}

describe('la lista de horas se coloca en la hora marcada al abrir', () => {
  it('cuenta con la marca que ya pinta la lista', () => {
    const { list, queried } = fakeList(20)
    scrollSelectedIntoView(list)
    expect(queried).toEqual(['[data-selected="true"]'])
  })

  it('deja la lista arriba cuando la hora marcada es la primera', () => {
    const { list, element } = fakeList(0)
    scrollSelectedIntoView(list)
    expect(element.scrollTop).toBe(0)
  })

  it.each([16, 20, 40, 47])('deja la hora %i entera dentro de la parte visible de la lista', (slot) => {
    const { list, element } = fakeList(slot)
    scrollSelectedIntoView(list)

    const slotMiddle = slot * SLOT_HEIGHT + SLOT_HEIGHT / 2
    const visibleFrom = element.scrollTop
    const visibleTo = element.scrollTop + LIST_HEIGHT

    expect(element.scrollTop).toBeGreaterThan(0)
    expect(slotMiddle).toBeGreaterThanOrEqual(visibleFrom)
    expect(slotMiddle).toBeLessThanOrEqual(visibleTo)
    // Centrada, no solo asomando por el borde: así se puede subir y bajar desde ahí.
    expect(slotMiddle - visibleFrom).toBeCloseTo(LIST_HEIGHT / 2, 0)
  })

  it('no toca el scroll cuando no hay hora elegida', () => {
    const { list, element } = fakeList(null)
    expect(() => scrollSelectedIntoView(list)).not.toThrow()
    expect(element.scrollTop).toBe(0)
  })

  it('no revienta cuando el desplegable aún no ha montado la lista', () => {
    expect(() => scrollSelectedIntoView(null)).not.toThrow()
  })
})
