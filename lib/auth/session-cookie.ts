/**
 * Las cookies de sesión de Auth.js presentes en una cabecera `Cookie` CRUDA.
 *
 * Una sola utilidad, sin dependencias y sin decodificar nada, para dos usos:
 *   - el callback `jwt` de auth.ts, que solo necesita saber si HAY alguna (un
 *     login OAuth con cualquier cookie de sesión presente no abre sesión);
 *   - `POST /api/session/logout`, que decodifica y revoca TODAS.
 *
 * Por qué la cabecera cruda y no `cookies()` de Next: Auth.js lee la cabecera
 * original con su propio parser, que se queda con la PRIMERA aparición de un
 * nombre repetido, mientras que la colección de Next se queda con la última.
 * Aquí no se elige ninguna: cada aparición cuenta. Tampoco depende del
 * protocolo: se reconocen los dos prefijos (`__Secure-`, `__Host-`) y el nombre
 * normal a la vez.
 */

import { getToken } from 'next-auth/jwt'

export interface SessionCookie {
  /** Nombre base (sin el índice de fragmento): es la `salt` con la que Auth.js firmó el JWT. */
  name: string
  /** Valor reensamblado (los fragmentos `.0`, `.1`… unidos en orden numérico). */
  value: string
}

/**
 * Regla de Auth.js, no la canónica: `SessionStore` toma TODA cookie con valor
 * no vacío cuyo nombre EMPIECE por el nombre activo
 * (`@auth/core/lib/utils/cookie.js:128–133`: `name.startsWith(sessionCookiePrefix) || !value`),
 * así que `authjs.session-tokenX` o `authjs.session-token.abc` también cuentan.
 */
export const SESSION_COOKIE_PREFIXES = [
  '__Secure-authjs.session-token',
  '__Host-authjs.session-token',
  'authjs.session-token',
] as const

const startsWithSessionPrefix = (name: string) => SESSION_COOKIE_PREFIXES.some((p) => name.startsWith(p))

const SESSION_COOKIE = /^((?:__Secure-|__Host-)?authjs\.session-token)(?:\.(\d+))?$/

function decodeValue(raw: string): string {
  let value = raw.trim()
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Cada par `nombre=valor` de la cabecera, en orden y sin deduplicar. */
function pairs(cookieHeader: string): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = []
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 1) continue
    out.push({ name: part.slice(0, eq).trim(), value: decodeValue(part.slice(eq + 1)) })
  }
  return out
}

/**
 * Cada cookie de sesión de la cabecera: una entrada por aparición de un nombre
 * entero y, por cada nombre con fragmentos, una por «ronda» (la k-ésima
 * aparición de cada fragmento, o la última si falta). Una cookie vacía o
 * ilegible cuenta igual: aquí solo se lista, no se valida.
 */
export function listSessionCookies(cookieHeader: string): SessionCookie[] {
  const groups = new Map<string, { whole: string[]; chunks: Map<number, string[]> }>()
  for (const { name, value } of pairs(cookieHeader)) {
    const match = SESSION_COOKIE.exec(name)
    if (!match) continue
    const [, base, index] = match
    const group = groups.get(base) ?? { whole: [], chunks: new Map<number, string[]>() }
    groups.set(base, group)
    if (index === undefined) {
      group.whole.push(value)
    } else {
      const list = group.chunks.get(Number(index)) ?? []
      list.push(value)
      group.chunks.set(Number(index), list)
    }
  }

  const out: SessionCookie[] = []
  const push = (name: string, value: string) => {
    // Una cookie vacía es lo que queda tras cualquier borrado: no es una sesión.
    if (value !== '') out.push({ name, value })
  }
  for (const [name, { whole, chunks }] of groups) {
    for (const value of whole) push(name, value)
    if (chunks.size === 0) continue
    const indexes = [...chunks.keys()].sort((a, b) => a - b)
    const rounds = Math.max(...[...chunks.values()].map((occurrences) => occurrences.length))
    for (let k = 0; k < rounds; k++) {
      const value = indexes
        .map((i) => {
          const occurrences = chunks.get(i) as string[]
          return occurrences[Math.min(k, occurrences.length - 1)]
        })
        .join('')
      push(name, value)
    }
  }
  return out
}

/**
 * ¿Hay alguna cookie de sesión según la regla de Auth.js? Cualquier cookie con
 * valor NO vacío cuyo nombre empiece por uno de los prefijos. Es la guarda del
 * login OAuth.
 */
export function hasSessionCookie(cookieHeader: string): boolean {
  return pairs(cookieHeader).some(({ name, value }) => startsWithSessionPrefix(name) && value !== '')
}

/** Los nombres crudos que empiezan por un prefijo de sesión (vacíos o no), una vez cada uno: lo que hay que borrar. */
export function sessionCookieNames(cookieHeader: string): string[] {
  const names = new Set<string>()
  for (const { name } of pairs(cookieHeader)) {
    if (startsWithSessionPrefix(name)) names.add(name)
  }
  return [...names]
}

/**
 * El valor EFECTIVO de cada cookie de sesión, el que Auth.js entrega a
 * `jwt.decode`, obtenido con el propio `getToken` público de `next-auth/jwt` en
 * modo `raw` (`@auth/core/jwt.js:85–106`): usa el parser y el `SessionStore`
 * reales (primera aparición, comillas y espacios exactamente como ellos, orden
 * de fragmentos, nombres por prefijo) sin imitarlos. `parse` y `SessionStore` no
 * están exportados por el paquete. Solo se le pasa la cabecera `Cookie`: nunca
 * `Authorization`. Un valor por cada uno de los tres nombres, solo si no vacío.
 */
export async function rawSessionValues(cookieHeader: string): Promise<SessionCookie[]> {
  const out: SessionCookie[] = []
  for (const name of SESSION_COOKIE_PREFIXES) {
    const value = await getToken({
      req: { headers: new Headers({ cookie: cookieHeader }) },
      raw: true,
      cookieName: name,
      secureCookie: name !== 'authjs.session-token',
    })
    if (value) out.push({ name, value })
  }
  return out
}

/**
 * Guarda del login OAuth: hay sesión si la enumeración por prefijo encuentra una
 * cookie no vacía O si Auth.js (getToken raw) resuelve un valor no vacío para
 * alguno de los tres nombres. La unión: nunca menos estricta que cada una sola
 * (el parser de Auth.js conserva comillas, así que `""` es no vacío para él).
 */
export async function sessionCookiePresent(cookieHeader: string): Promise<boolean> {
  if (hasSessionCookie(cookieHeader)) return true
  try {
    return (await rawSessionValues(cookieHeader)).length > 0
  } catch {
    return true // fail closed: si no se puede leer como Auth.js, no se abre sesión
  }
}

/**
 * Opciones de `Set-Cookie` para borrar una cookie de sesión por su nombre crudo.
 * Las de prefijo `__Secure-`/`__Host-` solo se borran si el `Set-Cookie` lleva
 * `Secure` (y `__Host-` además `Path=/` y sin `Domain`).
 */
export function sessionCookieClearing(name: string) {
  return {
    name,
    value: '',
    path: '/',
    expires: new Date(0),
    maxAge: 0,
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: name.startsWith('__Secure-') || name.startsWith('__Host-'),
  }
}

/**
 * Cuando el callback `jwt` devuelve `null`, Auth.js añade su propio borrado de
 * la cookie de sesión con `Max-Age=0` y sin `Expires`
 * (`@auth/core/lib/actions/callback/index.js:86–88`, `lib/utils/cookie.js:195–202`).
 * Next, al fundirlo con lo que escribió `cookies().set()`, da prioridad a la
 * homónima de la respuesta de Auth.js y al parsearla `compact()` pierde el `0`
 * (`next/dist/server/web/spec-extension/adapters/request-cookies.js:93–109`): la
 * cabecera final queda `name=; Path=/; Secure; HttpOnly` sin caducidad y el
 * navegador conserva una cookie vacía que vuelve a bloquear el siguiente intento.
 * Aquí se reescribe cada `Set-Cookie` de una cookie de sesión VACÍA para que
 * caduque de verdad. Una cookie de sesión con valor no se toca.
 */
const EMPTY_SESSION_COOKIE = /^((?:__Secure-|__Host-)?authjs\.session-token[^=;\s]*)=;/

export function withExpiredSessionCookies(response: Response): Response {
  const lines = response.headers.getSetCookie()
  if (!lines.some((line) => EMPTY_SESSION_COOKIE.test(line))) return response
  const headers = new Headers(response.headers)
  headers.delete('set-cookie')
  for (const line of lines) {
    const match = EMPTY_SESSION_COOKIE.exec(line)
    if (!match) {
      headers.append('set-cookie', line)
      continue
    }
    const name = match[1]
    const secure = name.startsWith('__')
    headers.append(
      'set-cookie',
      `${name}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; SameSite=lax${secure ? '; Secure' : ''}`,
    )
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}
