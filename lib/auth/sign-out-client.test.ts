import { describe, expect, it, vi } from 'vitest'
import { signOutWithRevocation } from './sign-out-client'

describe('cierre de sesión desde la interfaz', () => {
  it('revoca primero y solo después cierra la sesión del navegador', async () => {
    const order: string[] = []
    const revoke = vi.fn(async () => { order.push('revoke'); return true })
    const signOut = vi.fn(async () => { order.push('signOut') })

    expect(await signOutWithRevocation({ revoke, signOut })).toBe('signed-out')
    expect(order).toEqual(['revoke', 'signOut'])
  })

  it('si el servidor no puede revocar, NO cierra y devuelve failed', async () => {
    const signOut = vi.fn()

    expect(await signOutWithRevocation({ revoke: async () => false, signOut })).toBe('failed')
    expect(signOut).not.toHaveBeenCalled()
  })

  it('si la petición revienta (sin red) también devuelve failed sin cerrar', async () => {
    const signOut = vi.fn()

    expect(await signOutWithRevocation({ revoke: async () => { throw new Error('offline') }, signOut })).toBe('failed')
    expect(signOut).not.toHaveBeenCalled()
  })
})
