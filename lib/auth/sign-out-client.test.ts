import { describe, expect, it, vi } from 'vitest'
import { requestSessionRevocation, runSignOut, signOutWithRevocation } from './sign-out-client'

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

  it('si el segundo paso (signOut) se rechaza, devuelve failed en vez de propagar el error', async () => {
    const result = await signOutWithRevocation({
      revoke: async () => true,
      signOut: async () => { throw new Error('navegación fallida') },
    })

    expect(result).toBe('failed')
  })
})

describe('runSignOut: botón usable tras un fallo (Sidebar, cuenta huérfana, reautenticar)', () => {
  function harness(overrides: Partial<Parameters<typeof runSignOut>[0]> = {}) {
    const state = { signingOut: false, failed: false, calls: [] as string[] }
    const deps = {
      callbackUrl: '/login',
      revoke: async () => true,
      signOut: vi.fn(async (url: string) => { state.calls.push(url) }),
      setSigningOut: (v: boolean) => { state.signingOut = v },
      setFailed: (v: boolean) => { state.failed = v },
      ...overrides,
    }
    return { state, deps }
  }

  it('con éxito navega a su callbackUrl y deja el botón en «cerrando» (la página se va)', async () => {
    const { state, deps } = harness({ callbackUrl: '/login?callbackUrl=/settings' })

    expect(await runSignOut(deps)).toBe('signed-out')
    expect(state.calls).toEqual(['/login?callbackUrl=/settings'])
    expect(state).toMatchObject({ signingOut: true, failed: false })
  })

  it('si el servidor no confirma la revocación: no cierra, avisa y el botón vuelve a estar usable', async () => {
    const { state, deps } = harness({ revoke: async () => false })

    expect(await runSignOut(deps)).toBe('failed')
    expect(deps.signOut).not.toHaveBeenCalled()
    expect(state).toMatchObject({ signingOut: false, failed: true })
  })

  it('si la petición de revocación revienta: avisa y el botón vuelve a estar usable', async () => {
    const { state, deps } = harness({ revoke: async () => { throw new Error('offline') } })

    expect(await runSignOut(deps)).toBe('failed')
    expect(state).toMatchObject({ signingOut: false, failed: true })
  })

  it('si falla la navegación o limpieza cliente (signOut rechaza): avisa y no deja el botón colgado', async () => {
    const { state, deps } = harness({ signOut: vi.fn(async () => { throw new Error('csrf') }) })

    expect(await runSignOut(deps)).toBe('failed')
    expect(state).toMatchObject({ signingOut: false, failed: true })
  })

  it('un reintento limpia el aviso anterior', async () => {
    const { state, deps } = harness()
    state.failed = true

    await runSignOut(deps)

    expect(state.failed).toBe(false)
  })
})

describe('requestSessionRevocation (test de calidad)', () => {
  it('pide la revocación al servidor con POST y credenciales del mismo origen y devuelve si fue bien', async () => {
    const ok = vi.fn(async () => new Response('{"success":true}', { status: 200 }))
    const ko = vi.fn(async () => new Response('{"success":false}', { status: 500 }))

    expect(await requestSessionRevocation(ok as unknown as typeof fetch)).toBe(true)
    expect(ok).toHaveBeenCalledWith('/api/session/logout', { method: 'POST', credentials: 'same-origin' })
    expect(await requestSessionRevocation(ko as unknown as typeof fetch)).toBe(false)
  })
})
