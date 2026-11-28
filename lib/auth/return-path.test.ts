import { describe, expect, it } from 'vitest'
import { safeReturnPath } from './return-path'

describe('volver tras iniciar sesión', () => {
  it('acepta una ruta interna', () => {
    expect(safeReturnPath('/settings')).toBe('/settings')
  })

  it('usa /home cuando no hay destino', () => {
    expect(safeReturnPath(null)).toBe('/home')
    expect(safeReturnPath('')).toBe('/home')
  })

  it('no deja que el destino saque al navegador de la aplicación', () => {
    // Abrir /login?callbackUrl=https://otro.sitio manda a otro sitio si se usa
    // tal cual: por eso solo valen rutas internas.
    expect(safeReturnPath('//evil.example')).toBe('/home')
    expect(safeReturnPath('https://evil.example')).toBe('/home')
    expect(safeReturnPath('javascript:alert(1)')).toBe('/home')
    expect(safeReturnPath('settings')).toBe('/home')
  })
})
