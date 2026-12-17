import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FRESH_SIGNUP_MAX,
  FRESH_SIGNUP_TTL_MS,
  consumeFreshSignup,
  freshSignupCount,
  markFreshSignup,
} from './fresh-signups'

const attempt = { userId: 'u1', provider: 'github', state: 'state-1' }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-17T10:00:00Z'))
  // Vacía el estado del módulo: consume lo que pudiera quedar.
  vi.advanceTimersByTime(FRESH_SIGNUP_TTL_MS * 2)
  markFreshSignup({ userId: 'purga', provider: 'x', state: 'x' })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('marca de alta inicial ligada al intento', () => {
  it('se consume una sola vez', () => {
    markFreshSignup(attempt)

    expect(consumeFreshSignup(attempt)).toBe(true)
    expect(consumeFreshSignup(attempt)).toBe(false)
  })

  it('sin marcar, no se consume', () => {
    expect(consumeFreshSignup(attempt)).toBe(false)
  })

  it('caduca a los 60 s (relojes simulados)', () => {
    markFreshSignup(attempt)
    vi.advanceTimersByTime(FRESH_SIGNUP_TTL_MS + 1)

    expect(consumeFreshSignup(attempt)).toBe(false)
  })

  it('dentro del plazo sigue valiendo', () => {
    markFreshSignup(attempt)
    vi.advanceTimersByTime(FRESH_SIGNUP_TTL_MS - 1)

    expect(consumeFreshSignup(attempt)).toBe(true)
  })

  it('un proveedor distinto no la consume, y la marca sigue disponible para el suyo', () => {
    markFreshSignup(attempt)

    expect(consumeFreshSignup({ ...attempt, provider: 'google' })).toBe(false)
    expect(consumeFreshSignup(attempt)).toBe(true)
  })

  it('otro intento (state) o otro usuario tampoco la consumen', () => {
    markFreshSignup(attempt)

    expect(consumeFreshSignup({ ...attempt, state: 'state-2' })).toBe(false)
    expect(consumeFreshSignup({ ...attempt, userId: 'u2' })).toBe(false)
    expect(consumeFreshSignup(attempt)).toBe(true)
  })

  it('al insertar se purgan las entradas caducadas no consumidas', () => {
    markFreshSignup({ ...attempt, userId: 'abandonada-1' })
    markFreshSignup({ ...attempt, userId: 'abandonada-2' })
    expect(freshSignupCount()).toBeGreaterThanOrEqual(2)

    vi.advanceTimersByTime(FRESH_SIGNUP_TTL_MS + 1)
    markFreshSignup(attempt)

    expect(freshSignupCount()).toBe(1)
  })

  it('el Map tiene tope: al llenarse descarta las más antiguas', () => {
    for (let i = 0; i < FRESH_SIGNUP_MAX + 50; i++) {
      markFreshSignup({ userId: `u${i}`, provider: 'github', state: 's' })
    }

    expect(freshSignupCount()).toBeLessThanOrEqual(FRESH_SIGNUP_MAX)
    expect(consumeFreshSignup({ userId: 'u0', provider: 'github', state: 's' })).toBe(false)
    expect(consumeFreshSignup({ userId: `u${FRESH_SIGNUP_MAX + 49}`, provider: 'github', state: 's' })).toBe(true)
  })
})
