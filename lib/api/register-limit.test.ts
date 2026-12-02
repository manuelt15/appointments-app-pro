import { beforeEach, describe, expect, it } from 'vitest'
import {
  FIRST_LOCK_MS,
  FORGET_AFTER_MS,
  checkRegister,
  recordRegister,
  registerIp,
  resetRegisterLimit,
  sleep,
} from './register-limit'

const IP = '203.0.113.9'

describe('cuota del alta por IP', () => {
  beforeEach(() => {
    resetRegisterLimit()
  })

  it('deja pasar los primeros intentos sin retardo', () => {
    expect(checkRegister(IP)).toEqual({ allowed: true, retryAfterMs: 0 })
    expect(recordRegister(IP)).toBe(0)
    expect(recordRegister(IP)).toBe(0)
    expect(recordRegister(IP)).toBe(0)
  })

  it('añade un retardo que dobla y luego bloquea temporalmente', () => {
    const start = 1_000_000
    expect(recordRegister(IP, start)).toBe(0)
    expect(recordRegister(IP, start + 1)).toBe(0)
    expect(recordRegister(IP, start + 2)).toBe(0)
    expect(recordRegister(IP, start + 3)).toBe(250)
    expect(recordRegister(IP, start + 4)).toBe(500)
    expect(recordRegister(IP, start + 5)).toBe(1_000)
    expect(recordRegister(IP, start + 6)).toBe(2_000)
    expect(recordRegister(IP, start + 7)).toBe(2_000)

    const verdict = checkRegister(IP, start + 7)
    expect(verdict.allowed).toBe(false)
    expect(verdict.retryAfterMs).toBe(FIRST_LOCK_MS)
  })

  it('al expirar el bloqueo abre una ventana nueva y el siguiente bloqueo dura el doble', () => {
    const start = 1_000_000
    for (let i = 0; i < 8; i += 1) recordRegister(IP, start + i)

    const afterLock = start + 8 + FIRST_LOCK_MS + 1
    expect(checkRegister(IP, afterLock).allowed).toBe(true)

    // La ventana nueva vuelve a dar tres intentos gratis.
    expect(recordRegister(IP, afterLock)).toBe(0)
    for (let i = 1; i <= 7; i += 1) recordRegister(IP, afterLock + i)
    expect(checkRegister(IP, afterLock + 7).retryAfterMs).toBe(FIRST_LOCK_MS * 2)
  })

  it('olvida el contador tras un rato sin intentos', () => {
    const start = 1_000_000
    for (let i = 0; i < 8; i += 1) recordRegister(IP, start + i)

    const later = start + 7 + FORGET_AFTER_MS + 1
    expect(checkRegister(IP, later)).toEqual({ allowed: true, retryAfterMs: 0 })
    expect(recordRegister(IP, later)).toBe(0)
  })

  it('cuenta por separado cada IP', () => {
    for (let i = 0; i < 8; i += 1) recordRegister(IP)

    expect(checkRegister(IP).allowed).toBe(false)
    expect(checkRegister('198.51.100.2').allowed).toBe(true)
  })

  it('lee la IP del proxy y cae a x-real-ip o a un valor fijo', () => {
    expect(registerIp(new Headers({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }))).toBe('203.0.113.9')
    expect(registerIp(new Headers({ 'x-real-ip': '198.51.100.2' }))).toBe('198.51.100.2')
    expect(registerIp(new Headers())).toBe('sin-ip')
  })
})

describe('sleep', () => {
  it('espera el tiempo pedido', async () => {
    const start = Date.now()
    await sleep(20)
    expect(Date.now() - start).toBeGreaterThanOrEqual(15)
  })
})
