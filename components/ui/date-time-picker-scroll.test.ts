import type { RefObject } from 'react'
import { describe, expect, it } from 'vitest'
import { scrollSelectedIntoView, timeListRefCallback } from './date-time-picker'

const LIST_HEIGHT = 256 // max-h-64 del contenedor de horas
const SLOT_HEIGHT = 30

/** Doble del contenedor de horas: la lista de 48 botones y su scroll.
 *  `containerOffset` simula el desfase real: `offsetTop` se mide contra el ancestro
 *  posicionado (el wrapper del popover o el diálogo), no contra la lista. */
function fakeList(selectedSlot: number | null, height = LIST_HEIGHT, containerOffset = 0) {
  const queried: string[] = []
  const list = {
    clientHeight: height,
    scrollTop: 0,
    offsetTop: containerOffset,
    querySelector(selector: string) {
      queried.push(selector)
      return selectedSlot === null
        ? null
        : { offsetTop: containerOffset + selectedSlot * SLOT_HEIGHT, offsetHeight: SLOT_HEIGHT }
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

  it('descuenta el desfase de la lista dentro del popover o del diálogo', () => {
    // En el DOM real `offsetTop` del botón se mide contra el wrapper posicionado, que
    // incluye el calendario encima de la lista. Sin restar el offset de la lista, la
    // hora marcada se va al fondo y la lista se abre en otra hora (09:00 se veía 12:00).
    const slot = 18 // 09:00
    const { list, element } = fakeList(slot, LIST_HEIGHT, 321)
    scrollSelectedIntoView(list)

    expect(element.scrollTop).toBeCloseTo(slot * SLOT_HEIGHT - (LIST_HEIGHT - SLOT_HEIGHT) / 2, 0)
  })

  it('no revienta cuando el desplegable aún no ha montado la lista', () => {
    expect(() => scrollSelectedIntoView(null)).not.toThrow()
  })
})

describe('el cableado del ref: la lista se centra en cuanto se monta', () => {
  it('al montar guarda el nodo y lo centra en la hora marcada', () => {
    // Radix monta la lista en el primer `open`: el ref es el mismo commit, así
    // que sin esta llamada la lista se abre siempre por arriba y la hora
    // elegida no se ve.
    const { element } = fakeList(20)
    const ref = { current: null } as unknown as RefObject<HTMLDivElement | null>

    timeListRefCallback(ref)(element as unknown as HTMLDivElement)

    expect(ref.current).toBe(element)
    expect(element.scrollTop).toBeGreaterThan(0)
  })

  it('al desmontar olvida el nodo y no revienta', () => {
    const { element } = fakeList(20)
    const ref = { current: element as unknown as HTMLDivElement } as RefObject<HTMLDivElement | null>

    expect(() => timeListRefCallback(ref)(null)).not.toThrow()
    expect(ref.current).toBeNull()
  })
})
