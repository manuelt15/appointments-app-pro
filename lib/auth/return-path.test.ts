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

  it('acepta una ruta interna con su query', () => {
    expect(safeReturnPath('/settings?tab=general')).toBe('/settings?tab=general')
  })

  it('rechaza lo que el navegador normaliza hacia otro sitio', () => {
    // La barra invertida, los controles y los espacios no se ven en la barra de
    // direcciones pero el navegador los recorta o los convierte en `/`:
    // `new URL('/\\evil.example', origen).href` es `http://evil.example/`, y
    // `/%09/evil.example` decodifica a `/\t/evil.example`, que acaba igual fuera.
    const outside = [
      '//evil.example',
      '/\\evil.example',
      '/%5Cevil.example',
      '/\tevil.example',
      '/%09/evil.example',
      'http://evil.example',
      'javascript:alert(1)',
    ]

    for (const target of outside) {
      expect(safeReturnPath(target)).toBe('/home')
    }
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
