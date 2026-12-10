import { describe, expect, it } from 'vitest'
import { buildCsp, generateNonce } from './csp'

describe('buildCsp', () => {
  it('en producción restringe scripts con nonce, sin unsafe-inline ni unsafe-eval', () => {
    const csp = buildCsp('abc', false)
    expect(csp).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("connect-src 'self'")
    expect(csp).not.toContain('unsafe-inline')
    expect(csp).not.toContain('unsafe-eval')
  })

  it('conserva la protección contra framing y formularios externos', () => {
    const csp = buildCsp('abc', false)
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("base-uri 'self'")
    expect(csp).toContain("form-action 'self'")
  })

  it('en desarrollo permite eval y websockets para el HMR', () => {
    const csp = buildCsp('abc', true)
    expect(csp).toContain("'unsafe-eval'")
    expect(csp).toContain('ws:')
  })

  it('genera un nonce distinto en cada llamada', () => {
    expect(generateNonce()).not.toBe(generateNonce())
  })
})
