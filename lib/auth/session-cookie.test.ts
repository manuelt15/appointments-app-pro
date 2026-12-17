import { describe, expect, it } from 'vitest'
import { getToken } from 'next-auth/jwt'
// El paquete no exporta estas rutas: se importa el fichero instalado para
// comparar contra el SessionStore y el parser reales.
import { SessionStore } from '../../node_modules/@auth/core/lib/utils/cookie.js'
import { parse } from '../../node_modules/@auth/core/lib/vendored/cookie.js'
import {
  hasSessionCookie,
  listSessionCookies,
  sessionCookieNames,
  rawSessionValues,
  sessionCookiePresent,
  withExpiredSessionCookies,
} from './session-cookie'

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

  it('caduca cada Set-Cookie de sesión vacío por separado y con sus atributos (Secure solo con prefijo)', () => {
    const res = new Response(null, { status: 302, headers: { location: '/home' } })
    res.headers.append('set-cookie', `${SECURE}=; Path=/; Secure; HttpOnly`)
    res.headers.append('set-cookie', `${PLAIN}.0=; Path=/; Max-Age=0; HttpOnly`)
    res.headers.append('set-cookie', '__Host-authjs.session-token=; Path=/; Secure; HttpOnly')
    res.headers.append('set-cookie', `${SECURE}=valor; Path=/; Secure; HttpOnly`)
    res.headers.append('set-cookie', 'otra=; Path=/')

    expect(withExpiredSessionCookies(res).headers.getSetCookie()).toEqual([
      `${SECURE}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; SameSite=lax; Secure`,
      `${PLAIN}.0=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; SameSite=lax`,
      `__Host-authjs.session-token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; SameSite=lax; Secure`,
      `${SECURE}=valor; Path=/; Secure; HttpOnly`,
      'otra=; Path=/',
    ])
  })

  it('conserva cuerpo, estado y cabeceras de la respuesta al reescribir', async () => {
    const res = new Response('{"ok":false}', {
      status: 401,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    })
    res.headers.append('set-cookie', `${PLAIN}=; Path=/; HttpOnly`)

    const fixed = withExpiredSessionCookies(res)

    expect(fixed.status).toBe(401)
    expect(fixed.headers.get('content-type')).toBe('application/json')
    expect(fixed.headers.get('cache-control')).toBe('no-store')
    expect(await fixed.text()).toBe('{"ok":false}')
  })

  it('una respuesta sin ningún Set-Cookie se devuelve tal cual', () => {
    const res = new Response('ok', { status: 200 })

    expect(withExpiredSessionCookies(res)).toBe(res)
  })

  it('una cookie de sesión con valor (segura o __Host-) no se toca', () => {
    const res = new Response(null, { status: 302 })
    const host = '__Host-authjs.session-token=valor; Path=/; Secure; HttpOnly'
    res.headers.append('set-cookie', `${SECURE}=valor; Path=/; Secure; HttpOnly`)
    res.headers.append('set-cookie', host)

    expect(withExpiredSessionCookies(res).headers.getSetCookie()).toEqual([
      `${SECURE}=valor; Path=/; Secure; HttpOnly`,
      host,
    ])
  })

  it('un fragmento vacío entre fragmentos llenos no quita la sesión de la lista', () => {
    expect(listSessionCookies(`${PLAIN}.0=abc; ${PLAIN}.1=`)).toEqual([{ name: PLAIN, value: 'abc' }])
    expect(listSessionCookies(`${SECURE}.0=; ${SECURE}.1=xyz`)).toEqual([{ name: SECURE, value: 'xyz' }])
  })

  it('nombre repetido vacío y lleno: la aparición vacía no cuenta y la llena sí', () => {
    expect(listSessionCookies(`${PLAIN}=; ${PLAIN}=valor`)).toEqual([{ name: PLAIN, value: 'valor' }])
    expect(listSessionCookies(`${PLAIN}=valor; ${PLAIN}=`)).toEqual([{ name: PLAIN, value: 'valor' }])
    expect(listSessionCookies(`${PLAIN}=; ${PLAIN}=`)).toEqual([])
    expect(listSessionCookies(`${PLAIN}.0=; ${PLAIN}.0=lleno`)).toEqual([{ name: PLAIN, value: 'lleno' }])
  })

  it('no confunde cookies que no empiezan por el prefijo', () => {
    expect(listSessionCookies('xauthjs.session-token=1; my-authjs.session-token=2')).toEqual([])
    expect(hasSessionCookie('xauthjs.session-token=1; my-authjs.session-token=2')).toBe(false)
  })
})

describe('regla de Auth.js: todo nombre que EMPIECE por el prefijo con valor no vacío', () => {
  it.each([
    ['sufijo raro', `${PLAIN}X=v`],
    ['fragmento no numérico', `${PLAIN}.abc=v`],
    ['seguro con sufijo', `${SECURE}-extra=v`],
    ['__Host- con sufijo', '__Host-authjs.session-token_z=v'],
  ])('hasSessionCookie detecta %s', (_n, header) => {
    expect(hasSessionCookie(`a=1; ${header}`)).toBe(true)
  })

  it('una cookie con prefijo y valor vacío no cuenta', () => {
    expect(hasSessionCookie(`${PLAIN}X=; ${SECURE}.0=`)).toBe(false)
  })

  it('sessionCookieNames incluye los nombres con sufijo raro (para borrarlos)', () => {
    expect(sessionCookieNames(`${PLAIN}X=1; ${PLAIN}.abc=2; otra=3`).sort()).toEqual([`${PLAIN}.abc`, `${PLAIN}X`])
  })

  it('withExpiredSessionCookies caduca también las vacías con sufijo raro', () => {
    const res = new Response(null)
    res.headers.append('set-cookie', `${PLAIN}X=; Path=/`)

    expect(withExpiredSessionCookies(res).headers.getSetCookie()[0]).toMatch(/^authjs\.session-tokenX=;.*Max-Age=0/)
  })
})

const real = (header: string, name: string) =>
  new SessionStore({ name, options: {} } as never, parse(header) as never, console as never).value

const NAMES = ['__Secure-authjs.session-token', '__Host-authjs.session-token', 'authjs.session-token']
const viaGetToken = async (header: string, name: string) =>
  (await getToken({
    req: { headers: new Headers({ cookie: header }) },
    raw: true,
    cookieName: name,
    secureCookie: name !== 'authjs.session-token',
  })) ?? ''

describe('rawSessionValues: el valor efectivo de Auth.js, no una imitación', () => {
  // Los casos de la comparación del CISO (ronda 9) más la matriz anterior.
  const entradas: Array<[string, string]> = [
    ['valor normal', `${PLAIN}=normal`],
    ['valor citado', `${PLAIN}="citado"`],
    ['citado vacío', `${PLAIN}=""`],
    ['espacios ASCII y tabulación', `${PLAIN}=  con espacios\t`],
    ['espacios Unicode (Latin-1, lo que cabe en una cabecera HTTP)', `${PLAIN}=\u00a0unicode\u0085`],
    ['base + fragmentos mezclados', `${PLAIN}=B; ${PLAIN}.1=y; ${PLAIN}.0=x`],
    ['sufijo raro y fragmentos', `${PLAIN}X=raro; ${PLAIN}.0=a; ${PLAIN}.1=b`],
    ['fragmento no numérico', `${PLAIN}.abc=k; ${PLAIN}.2=c; ${PLAIN}.1=b`],
    ['duplicados: gana la primera', `${PLAIN}=uno; ${PLAIN}=dos; ${PLAIN}.0=p; ${PLAIN}.0=q`],
    ['orden numérico', Array.from({ length: 12 }, (_, i) => `${SECURE}.${11 - i}=c${11 - i}`).join('; ')],
    ['vacías ignoradas', `${PLAIN}.0=; ${PLAIN}.1=z`],
    ['los tres prefijos', `${SECURE}=s; ${PLAIN}=n; __Host-authjs.session-token=h`],
  ]

  it.each(entradas)('%s: el valor por nombre es exactamente el de getToken raw y el de SessionStore', async (_n, header) => {
    const mios = await rawSessionValues(header)
    for (const name of NAMES) {
      const esperado = await viaGetToken(header, name)
      expect(mios.find((c) => c.name === name)?.value ?? '').toBe(esperado)
      expect(esperado).toBe(real(header, name))
    }
  })

  it('el citado vacío es presencia para Auth.js: la guarda lo bloquea (antes era un falso negativo)', async () => {
    expect(hasSessionCookie(`${PLAIN}=""`)).toBe(false)
    expect(await sessionCookiePresent(`${PLAIN}=""`)).toBe(true)
  })

  it('la guarda es la unión: lo que ve la enumeración o getToken', async () => {
    expect(await sessionCookiePresent(`${PLAIN}X=v`)).toBe(true)
    expect(await sessionCookiePresent(`${PLAIN}="citado"`)).toBe(true)
    expect(await sessionCookiePresent(`${PLAIN}=\u00a0`)).toBe(true)
    expect(await sessionCookiePresent('a=1; otra=2')).toBe(false)
    expect(await sessionCookiePresent(`${PLAIN}=; ${SECURE}.0=`)).toBe(false)
  })

  it('no devuelve entradas vacías: ni nombres ausentes ni cookies borradas', async () => {
    expect(await rawSessionValues('')).toEqual([])
    expect(await rawSessionValues('a=1; otra=2')).toEqual([])
    expect(await rawSessionValues(`${PLAIN}=; ${SECURE}.0=; ${PLAIN}X=`)).toEqual([])
  })

  it('la unión también cubre una cookie vacía seguida de la misma con valor (Auth.js se queda con la primera)', async () => {
    expect(hasSessionCookie(`${PLAIN}=; ${PLAIN}=valor`)).toBe(true)
    expect(await rawSessionValues(`${PLAIN}=; ${PLAIN}=valor`)).toEqual([])
    expect(await sessionCookiePresent(`${PLAIN}=; ${PLAIN}=valor`)).toBe(true)
  })

  it('si Auth.js no puede leer la cabecera (valor fuera de Latin-1), la guarda falla en cerrado', async () => {
    expect(hasSessionCookie('x=\u0100')).toBe(false)
    expect(await sessionCookiePresent('x=\u0100')).toBe(true)
  })
})
