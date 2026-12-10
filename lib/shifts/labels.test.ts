import { describe, expect, it } from 'vitest'
import { shiftTypeKey } from './labels'
import { es } from '@/lib/i18n/dictionaries/es'

describe('etiqueta de un tipo de turno', () => {
  it('traduce los cuatro tipos del modelo', () => {
    expect(shiftTypeKey('shift')).toBe('shifts.type.shift')
    expect(shiftTypeKey('vacation')).toBe('shifts.type.vacation')
    expect(shiftTypeKey('sick_leave')).toBe('shifts.type.sick_leave')
    expect(shiftTypeKey('time_off')).toBe('shifts.type.time_off')
  })

  it('da una etiqueta a lo que llega de una clave delegada', () => {
    // Una clave delegada solo distingue si se trabaja o no: el resto llega como
    // `unavailable`. Sin entrada en el diccionario, el PDF revienta al pintarlo.
    const key = shiftTypeKey('unavailable')

    expect(key).toBe('shifts.type.unavailable')
    expect(es[key]).toBe('No disponible')
  })
})
