import { describe, expect, it } from 'vitest'
import {
  SESSION_CLOCK_TOLERANCE_SECONDS,
  SESSION_MAX_AGE_SECONDS,
  hasLiveSession,
  revocationEndsAt,
  sessionEndsAt,
} from './session-lifetime'

const DAY_MS = 24 * 60 * 60 * 1000

// Los dos números de los que salen la vida de la sesión y la caducidad de la
// fila de revocación. Los tests del callback usan las constantes, así que sin
// este test el valor puede cambiar (30 días por 90) sin que nada se ponga rojo.
describe('008: vida absoluta de la sesion', () => {
  it('fija la vida maxima en 30 dias y la tolerancia de reloj en 15 s', () => {
    expect(SESSION_MAX_AGE_SECONDS).toBe(30 * 24 * 60 * 60)
    expect(SESSION_CLOCK_TOLERANCE_SECONDS).toBe(15)
  })

  it('la vida absoluta es inicio + 30 dias y la revocacion caduca 15 s despues', () => {
    const authAt = 1_700_000_000_000

    expect(sessionEndsAt(authAt)).toBe(authAt + 30 * DAY_MS)
    expect(revocationEndsAt(authAt)).toBe(authAt + 30 * DAY_MS + 15 * 1000)
  })

  it('un sid vacio no es una sesion viva', () => {
    const now = Date.now()

    expect(hasLiveSession({ sid: '', authAt: now }, now)).toBe(false)
    expect(hasLiveSession({ sid: 'sid-1', authAt: now }, now)).toBe(true)
  })

  it('justo en el final de la vida maxima la sesion sigue viva; un milisegundo despues ya no', () => {
    const authAt = 1_700_000_000_000
    const end = sessionEndsAt(authAt)

    expect(hasLiveSession({ sid: 'sid-1', authAt }, end)).toBe(true)
    expect(hasLiveSession({ sid: 'sid-1', authAt }, end + 1)).toBe(false)
  })
})
