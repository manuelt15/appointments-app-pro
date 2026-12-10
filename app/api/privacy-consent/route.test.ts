import { describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { PRIVACY_CONSENT_MAX_AGE } from '@/lib/legal/privacy'
import { DELETE, POST } from './route'

describe('POST /api/privacy-consent', () => {
  it('guarda el consentimiento en una cookie HttpOnly de corta vida', async () => {
    vi.stubEnv('AUTH_SECRET', 'fixture-secret')
    const request = new NextRequest('https://example.test/api/privacy-consent', {
      method: 'POST',
      headers: { origin: 'https://example.test', 'content-type': 'application/json' },
      body: JSON.stringify({ accepted: true }),
    })
    const response = await POST(request)
    vi.unstubAllEnvs()

    expect(response.status).toBe(200)
    const setCookie = response.headers.get('set-cookie') ?? ''
    expect(setCookie).toMatch(/^privacy_consent=\d+\.[a-f0-9]{64};/)
    expect(setCookie).toContain(`Max-Age=${PRIVACY_CONSENT_MAX_AGE}`)
    expect(setCookie).toContain('Path=/')
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie.toLowerCase()).toContain('samesite=lax')
  })

  it('la cookie caduca en diez minutos', () => {
    expect(PRIVACY_CONSENT_MAX_AGE).toBe(600)
  })
})

describe('DELETE /api/privacy-consent', () => {
  it('borra la cookie cuando se desmarca la casilla', async () => {
    const response = await DELETE()

    expect(response.status).toBe(200)
    const setCookie = response.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('privacy_consent=')
    expect(setCookie).toContain('Max-Age=0')
  })
})
