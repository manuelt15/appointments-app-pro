import { describe, expect, it } from 'vitest'
import { listSessionCookies, sessionCookieNames, withExpiredSessionCookies } from './session-cookie'

// La utilidad lee la cabecera `Cookie` CRUDA (como la recibe Auth.js), sin
// decodificar nada y sin depender del protocolo ni de `cookies()` de Next.
const SECURE = '__Secure-authjs.session-token'
const PLAIN = 'authjs.session-token'

describe('listSessionCookies: las cookies de sesión de la cabecera cruda', () => {
  it('cabecera vacía o sin cookies de sesión → lista vacía', () => {
    expect(listSessionCookies('')).toEqual([])
    expect(listSessionCookies('theme=dark; authjs.callback-url=%2Fhome; authjs.csrf-token=abc')).toEqual([])
  })

  it('devuelve la cookie con prefijo seguro y la normal, cada una con su valor', () => {
    const list = listSessionCookies(`a=1; ${SECURE}=tok-seguro; ${PLAIN}=tok-normal; b=2`)

    expect(list).toEqual([
      { name: SECURE, value: 'tok-seguro' },
      { name: PLAIN, value: 'tok-normal' },
    ])
  })

  it('reconoce también el prefijo __Host-', () => {
    expect(listSessionCookies('__Host-authjs.session-token=h')).toEqual([{ name: '__Host-authjs.session-token', value: 'h' }])
  })

  it('reensambla los fragmentos .0, .1, … en orden numérico (no alfabético)', () => {
    const parts = Array.from({ length: 11 }, (_, i) => `${SECURE}.${i}=p${i}`)
    const header = [...parts].reverse().join('; ')

    expect(listSessionCookies(header)).toEqual([
      { name: SECURE, value: 'p0p1p2p3p4p5p6p7p8p9p10' },
    ])
  })

  it('un nombre repetido da una entrada por aparición, con los valores distintos', () => {
    const list = listSessionCookies(`${PLAIN}=primero; x=1; ${PLAIN}=segundo`)

    expect(list.map((c) => c.value)).toEqual(['primero', 'segundo'])
  })

  it('fragmentos repetidos: se reensambla la k-ésima aparición de cada trozo', () => {
    const list = listSessionCookies(`${PLAIN}.0=a0; ${PLAIN}.1=a1; ${PLAIN}.0=b0; ${PLAIN}.1=b1`)

    expect(list.map((c) => c.value).sort()).toEqual(['a0a1', 'b0b1'])
  })

  it('una cookie ilegible cuenta como presente; una vacía (lo que queda tras un borrado) no', () => {
    expect(listSessionCookies(`${PLAIN}=`)).toEqual([])
    expect(listSessionCookies(`${SECURE}.0=; ${SECURE}.1=`)).toEqual([])
    expect(listSessionCookies(`${PLAIN}=%%%no-es-un-jwe`)).toHaveLength(1)
  })

  it('withExpiredSessionCookies caduca las cookies de sesión vacías y no toca el resto', async () => {
    const res = new Response(null, { status: 302, headers: { location: '/home' } })
    res.headers.append('set-cookie', `${SECURE}=; Path=/; Secure; HttpOnly; SameSite=lax`)
    res.headers.append('set-cookie', `${PLAIN}.0=; Path=/; Max-Age=0; HttpOnly; SameSite=lax`)
    res.headers.append('set-cookie', `${SECURE}=valor; Path=/; Secure; HttpOnly`)
    res.headers.append('set-cookie', 'otra=; Path=/')

    const fixed = withExpiredSessionCookies(res)
    const lines = fixed.headers.getSetCookie()

    expect(fixed.status).toBe(302)
    expect(fixed.headers.get('location')).toBe('/home')
    expect(lines[0]).toMatch(/^__Secure-authjs\.session-token=; Path=\/; Expires=Thu, 01 Jan 1970.*Max-Age=0.*; Secure/)
    expect(lines[1]).toMatch(/^authjs\.session-token\.0=;.*Max-Age=0/)
    expect(lines[1]).not.toMatch(/Secure/)
    expect(lines[2]).toBe(`${SECURE}=valor; Path=/; Secure; HttpOnly`)
    expect(lines[3]).toBe('otra=; Path=/')
  })

  it('sin cookies de sesión vacías devuelve la misma respuesta', () => {
    const res = new Response(null)
    res.headers.append('set-cookie', 'a=1; Path=/')

    expect(withExpiredSessionCookies(res)).toBe(res)
  })

  it('no confunde cookies parecidas que no son de sesión', () => {
    expect(listSessionCookies('xauthjs.session-token=1; authjs.session-token-extra=2; authjs.session-token.x=3')).toEqual([])
  })
})

describe('sessionCookieNames: los nombres crudos presentes (para borrarlos)', () => {
  it('lista cada nombre una vez, con sus fragmentos', () => {
    expect(
      sessionCookieNames(`${SECURE}.0=a; ${SECURE}.1=b; ${PLAIN}=c; ${PLAIN}=d; otra=1`).sort(),
    ).toEqual([PLAIN, `${SECURE}.0`, `${SECURE}.1`].sort())
  })

  it('sin cookies de sesión → vacío', () => {
    expect(sessionCookieNames('a=1')).toEqual([])
  })
})
