import type { TranslationKey } from '@/lib/i18n/translate'
import type { ShiftType } from '@/types'

/**
 * Dictionary key for each shift type. The stored value (`shift`, `vacation`,
 * `sick_leave`, `time_off`) never changes: only its on-screen name does.
 */
export const SHIFT_TYPE_KEYS: Record<ShiftType, TranslationKey> = {
  shift: 'shifts.type.shift',
  vacation: 'shifts.type.vacation',
  sick_leave: 'shifts.type.sick_leave',
  time_off: 'shifts.type.time_off',
}

/**
 * Una clave delegada solo distingue si alguien trabaja o no, asi que puede
 * llegar un tipo que no existe en el modelo. Sin esta salida, la etiqueta seria
 * `undefined` y el PDF del cuadrante reventaria al pintarla.
 */
const DELEGATED_UNAVAILABLE = 'unavailable'

export function shiftTypeKey(type: string): TranslationKey {
  if (type === DELEGATED_UNAVAILABLE) return 'shifts.type.unavailable'
  const key = SHIFT_TYPE_KEYS[type as ShiftType]
  return key ?? 'shifts.type.unavailable'
}
