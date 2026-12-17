import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// El repo no tiene jsdom: el cableado de los botones se vigila leyendo el
// fuente, como ya hace delete-account.test.tsx. Lo que se protege es que una
// salida de sesión VIVA pase siempre por la revocación confirmada; sin esto,
// volver a `signOut()` directo en cualquiera de los tres botones deja la suite
// en verde (mutantes comprobados en el gate de la ronda 4).
const DIRECT_SIGN_OUT = /\bsignOut\s*\(/

describe('008: las salidas de sesión viva usan la revocación confirmada', () => {
  it('Sidebar: el botón de cerrar sesión usa useSessionSignOut y no signOut directo', () => {
    const source = readFileSync('components/layout/Sidebar.tsx', 'utf8')

    expect(source).toContain("from '@/lib/auth/use-session-sign-out'")
    expect(source).toMatch(/useSessionSignOut\(\)/)
    expect(source).toContain("signOutConfirmed({ callbackUrl: '/login' })")
    expect(source).not.toMatch(DIRECT_SIGN_OUT)
    expect(source).toContain('nav.signOutFailed')
  })

  it('cuenta huérfana: el botón de cerrar sesión usa useSessionSignOut y avisa del fallo', () => {
    const source = readFileSync('app/(main)/orphan-account.tsx', 'utf8')

    expect(source).toContain("from '@/lib/auth/use-session-sign-out'")
    expect(source).toMatch(/useSessionSignOut\(\)/)
    expect(source).toContain("signOutConfirmed({ callbackUrl: '/login' })")
    expect(source).not.toMatch(DIRECT_SIGN_OUT)
    expect(source).toContain('nav.signOutFailed')
  })

  it('reautenticar en delete-account usa useSessionSignOut; los dos signOut directos de marcar/borrar se quedan', () => {
    const source = readFileSync('app/(main)/settings/delete-account.tsx', 'utf8')
    const reauthStart = source.indexOf('function reauthenticate()')
    const reauthEnd = source.indexOf('return (', reauthStart)
    const reauth = source.slice(reauthStart, reauthEnd)

    expect(reauthStart).toBeGreaterThan(-1)
    expect(source).toContain("from '@/lib/auth/use-session-sign-out'")
    expect(source).toMatch(/useSessionSignOut\(\)/)
    expect(reauth).toContain('signOutConfirmed({ callbackUrl: `/login?callbackUrl=${returnTo}` })')
    expect(reauth).not.toMatch(DIRECT_SIGN_OUT)
    // Solo quedan los dos cierres posteriores a marcar o borrar la cuenta.
    expect(source.match(/\bsignOut\s*\(/g)).toHaveLength(2)
  })
})
