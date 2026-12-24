import { createElement, createRef } from 'react'
import type { ReactNode } from 'react'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderInLocale } from '@/lib/i18n/test-locale'
import {
  DeleteAccountDialogBody,
  DeleteAccountOpenHint,
  DeleteAccountSection,
  deleteAccountRequest,
  dialogStateFromOutcome,
  type AccountSummary,
} from './delete-account'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('next-auth/react', () => ({ signOut: vi.fn() }))
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) =>
    createElement('a', { href }, children),
}))

const ACCOUNT = { name: 'Bar Pepe', employees: 3, shifts: 42 }

function body(confirmName: string, overrides: Partial<Parameters<typeof DeleteAccountDialogBody>[0]> = {}) {
  return renderInLocale(
    'es',
    createElement(DeleteAccountDialogBody, {
      account: ACCOUNT,
      loadError: false,
      confirmName,
      onConfirmNameChange: () => {},
      onCancel: () => {},
      onConfirm: () => {},
      deleting: false,
      error: '',
      reauth: false,
      onReauth: () => {},
      pending: false,
      inputRef: createRef<HTMLInputElement>(),
      ...overrides,
    }),
  )
}

function buttons(html: string) {
  return html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? []
}

function confirmButton(html: string) {
  return buttons(html).find((button) => button.includes('Borrar todo'))
}

function visibleText(html: string) {
  return html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ')
}

describe('sección de borrado de cuenta en Ajustes', () => {
  it('ofrece un botón destructivo de borde rojo y fondo transparente, nunca el primario', () => {
    const html = renderInLocale('es', createElement(DeleteAccountSection))

    const button = buttons(html).find((candidate) => candidate.includes('Borrar la cuenta'))
    expect(button).toBeDefined()
    expect(button).toContain('text-destructive')
    expect(button).toContain('border-destructive')
    expect(button).not.toMatch(/data-variant="default"/)
    expect(button).not.toContain('bg-primary')
  })

  it('monta el diálogo existente de components/ui/dialog con foco en el campo, no en el botón destructivo', () => {
    const source = readFileSync('app/(main)/settings/delete-account.tsx', 'utf8')

    expect(source).toContain("from '@/components/ui/dialog'")
    expect(source).toMatch(/<Dialog\b/)
    expect(source).toMatch(/<DialogContent\b/)
    expect(source).toContain('onOpenAutoFocus')
    expect(source).toContain('event.preventDefault()')
    expect(source).toContain('inputRef.current?.focus()')
  })
})

describe('cuerpo del diálogo de borrado', () => {
  it('enseña los números reales del negocio y el enlace a la exportación que ya existe', () => {
    const html = body('')
    const text = visibleText(html)

    expect(text).toContain('Empleados: 3')
    expect(text).toContain('Turnos: 42')
    expect(html).toContain('href="/history"')

    // Qué se borra, qué no cambia, el aviso del registro y el campo, en ese orden.
    const goes = text.indexOf('Empleados: 3')
    const stays = text.indexOf('Qué no cambia')
    const record = text.indexOf('registro de jornada')
    const field = text.indexOf('Escribe el nombre del negocio')
    expect(goes).toBeGreaterThan(-1)
    expect(stays).toBeGreaterThan(goes)
    expect(record).toBeGreaterThan(stays)
    expect(field).toBeGreaterThan(record)
  })

  it('deja el botón de borrar desactivado hasta que el nombre coincide exactamente', () => {
    expect(confirmButton(body(''))).toMatch(/\sdisabled(=""|\s|>)/)
    expect(confirmButton(body('Bar'))).toMatch(/\sdisabled(=""|\s|>)/)
    expect(confirmButton(body('bar pepe'))).toMatch(/\sdisabled(=""|\s|>)/)
  })

  it('activa el botón con el nombre exacto, con o sin espacios alrededor', () => {
    expect(confirmButton(body('Bar Pepe'))).not.toMatch(/\sdisabled(=""|\s|>)/)
    expect(confirmButton(body('  Bar Pepe  '))).not.toMatch(/\sdisabled(=""|\s|>)/)
  })

  it('no deja confirmar mientras no hay datos del negocio o hay un error', () => {
    expect(confirmButton(body('Bar Pepe', { account: null }))).toMatch(/\sdisabled(=""|\s|>)/)
    expect(confirmButton(body('Bar Pepe', { loadError: true }))).toMatch(/\sdisabled(=""|\s|>)/)
  })

  it('enseña el error real de la ruta cuando falla el borrado', () => {
    const html = body('Bar Pepe', { error: 'Sesión caducada: vuelve a entrar.' })

    expect(html).toContain('role="alert"')
    expect(visibleText(html)).toContain('Sesión caducada: vuelve a entrar.')
  })

  it('cuando la ruta pide volver a entrar lo explica y ofrece el botón, sin error seco', () => {
    const html = body('Bar Pepe', { reauth: true })
    const text = visibleText(html)

    expect(text).toContain('Por seguridad, para borrar la cuenta hay que volver a entrar')
    expect(text).toContain('Volver a entrar')
    // No es un fallo cualquiera: no se pinta como el `role="alert"` de error.
    expect(html).not.toContain('role="alert"')
  })

  it('el botón de volver a entrar cierra la sesión y regresa a Ajustes tras el login', () => {
    const source = readFileSync('app/(main)/settings/delete-account.tsx', 'utf8')

    expect(source).toContain("returnTo = '/settings'")
    expect(source).toContain('callbackUrl: `/login?callbackUrl=${returnTo}`')
    expect(source).toContain('signOutConfirmed({ callbackUrl: `/login?callbackUrl=${returnTo}` })')
  })
})

describe('cuenta huérfana: el negocio ya no existe', () => {
  const ORPHAN = { name: null, employees: 0, shifts: 0, orphan: true }

  it('lo explica en una línea y deja borrar sin escribir ningún nombre', () => {
    const html = body('', { account: ORPHAN })
    const text = visibleText(html)

    expect(text).toContain('El negocio de esta cuenta ya no existe')
    expect(confirmButton(html)).not.toMatch(/\sdisabled(=""|\s|>)/)
    // No hay nombre que comparar: el campo sobra.
    expect(html).not.toContain('id="delete-account-confirm"')
    expect(text).not.toContain('Escribe el nombre del negocio')
  })

  it('permite borrar un alta sin negocio sin ofrecer un historial inexistente', () => {
    const html = body('', { account: { ...ORPHAN, onboardingWithoutBusiness: true } })
    expect(visibleText(html)).toContain('Esta cuenta aún no tiene negocio ni registro de jornada.')
    expect(visibleText(html)).not.toContain('se fue con el negocio')
    expect(html).not.toContain('href="/history"')
    expect(confirmButton(html)).toBeDefined()
    expect(confirmButton(html)).not.toMatch(/\sdisabled(=""|\s|>)/)
  })

  it('no manda a descargar nada: el registro se fue con el negocio', () => {
    // Sin negocio no hay historial ni exportación. Pedir el PDF que ya no
    // existe manda al usuario a buscar una pantalla que no está.
    const html = body('', { account: { ...ORPHAN, employees: 2, shifts: 3 } })
    const text = visibleText(html)

    expect(text).toContain('El registro de jornada se fue con el negocio')
    expect(text).not.toContain('Descarga antes el registro de jornada')
    expect(text).not.toContain('descárgalo antes en PDF')
    // Los números siguen ahí: el `DELETE` sí borra lo que cuelga del negocio.
    expect(text).toContain('Empleados: 2')
    expect(text).toContain('Turnos: 3')
  })

  it('con negocio sigue el aviso de siempre y no el de la huérfana', () => {
    const text = visibleText(body(''))

    expect(text).toContain('Descarga antes el registro de jornada')
    expect(text).toContain('descárgalo antes: en Historial, mes a mes')
    expect(text).not.toContain('se fue con el negocio')
  })

  it('no ofrece el enlace al historial: sin negocio, /history devuelve a esta misma pantalla', () => {
    // El aviso se queda (el registro se va con el `DELETE`), pero el enlace no:
    // `/history` vive dentro de `(main)` y sin negocio vuelve a pintar la
    // huérfana, así que sería un callejón sin salida en la pantalla que existe
    // justo para que el usuario no se quede atrapado.
    const html = body('', { account: ORPHAN })

    expect(visibleText(html)).toContain('registro de jornada')
    expect(html).not.toContain('href="/history"')
    expect(visibleText(html)).not.toContain('Ir al historial para descargarlo')
  })
})

describe('el aviso bajo el botón no se contradice con el diálogo', () => {
  const ORPHAN = { name: null, employees: 0, shifts: 0, orphan: true }

  function hint(account: AccountSummary | null) {
    return visibleText(renderInLocale('es', createElement(DeleteAccountOpenHint, { account })))
  }

  it('en la huérfana no manda a descargar: el registro se fue con el negocio', () => {
    // El diálogo ya dice que no queda nada que descargar y no ofrece el
    // historial. Un «descarga el registro» debajo del botón promete una puerta
    // que no existe, y encima se lee antes que el propio diálogo.
    const text = hint(ORPHAN)

    expect(text).toContain('El registro de jornada se fue con el negocio')
    expect(text).not.toContain('Antes de confirmar, descarga el registro de jornada')
  })

  it('con negocio sigue pidiendo la descarga, como siempre', () => {
    expect(hint(ACCOUNT)).toContain('Antes de confirmar, descarga el registro de jornada.')
  })

  it('la sección pinta el aviso con la cuenta que ha cargado, no un texto fijo', () => {
    const source = readFileSync('app/(main)/settings/delete-account.tsx', 'utf8')

    expect(source).toContain('<DeleteAccountOpenHint account={account} />')
  })
})

describe('cuando la supresión no se ha podido terminar, la interfaz no dice que está hecha', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** El `fetch` del borrado devolviendo el estado pendiente de la ruta. */
  function stubPendingDelete() {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 409,
      json: async () => ({ success: false, details: { reason: 'deletion-pending' } }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('traduce el estado pendiente a su propio resultado, no a un error seco', async () => {
    stubPendingDelete()

    const outcome = await deleteAccountRequest(ACCOUNT, 'Bar Pepe', 'No se ha podido borrar la cuenta')

    expect(outcome).toEqual({ status: 'pending' })
    expect(dialogStateFromOutcome(outcome)).toEqual({ error: '', reauth: false, pending: true })
  })

  it('el mensaje al usuario dice la verdad: cuenta cerrada, acceso cortado y supresión pendiente', async () => {
    stubPendingDelete()

    const outcome = await deleteAccountRequest(ACCOUNT, 'Bar Pepe', 'No se ha podido borrar la cuenta')
    const html = body('Bar Pepe', dialogStateFromOutcome(outcome) ?? {})
    const text = visibleText(html)

    // Ni «cuenta borrada» ni un error seco: la cuenta está cerrada y el acceso,
    // cortado; la supresión queda pendiente de revisión. No se promete que
    // no haya nada que hacer ni se da un plazo que el código no controla.
    expect(text).toContain('Tu cuenta ya está cerrada')
    expect(text).toContain('el acceso, cortado')
    expect(text).toContain('queda pendiente')
    expect(text).toContain('pendiente de revisión')
    expect(text).not.toContain('no necesitas hacer nada más')
    expect(text).not.toContain('No se ha podido borrar la cuenta')
    // Sin plazo prometido: no se controla cuándo pasa el cron.
    expect(text).not.toMatch(/en \d+ (horas?|días?)/)
    expect(html).not.toContain('role="alert"')
  })

  it('el botón de borrar deja de estar disponible: la cuenta ya está cerrada', async () => {
    const html = body('Bar Pepe', { pending: true })

    expect(confirmButton(html)).toMatch(/\sdisabled(="?"|\s|>)/)
  })

  it('tras el estado pendiente se cierra la sesión y vuelve al login con el aviso correcto', () => {
    const source = readFileSync('app/(main)/settings/delete-account.tsx', 'utf8')

    expect(source).toContain("'/login?deleted=pending'")
  })
})

describe('cuando el borrado falla, el usuario se entera', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** El `fetch` del borrado devolviendo lo que diga el caso. */
  function stubDeleteFetch(response: unknown) {
    const fetchMock = vi.fn(async () => response)
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('ejecuta el `fetch` del fallo y el error real de la ruta llega a la vista', async () => {
    const fetchMock = stubDeleteFetch({
      ok: false,
      json: async () => ({ success: false, error: 'No se ha podido borrar: quedan turnos' }),
    })

    const outcome = await deleteAccountRequest(ACCOUNT, 'Bar Pepe', 'No se ha podido borrar la cuenta')
    const html = body('Bar Pepe', dialogStateFromOutcome(outcome) ?? {})

    expect(fetchMock).toHaveBeenCalledWith('/api/account', expect.objectContaining({ method: 'DELETE' }))
    expect(html).toContain('role="alert"')
    expect(visibleText(html)).toContain('No se ha podido borrar: quedan turnos')
  })

  it('el alta sin negocio usa el mismo DELETE y conserva la exigencia de reautenticar', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, json: async () => ({ details: { reason: 'reauth' } }) }))
    vi.stubGlobal('fetch', fetchMock)
    const outcome = await deleteAccountRequest({
      orphan: true, name: null, employees: 0, shifts: 0, onboardingWithoutBusiness: true,
    }, '', 'No se ha podido borrar la cuenta')
    expect(fetchMock).toHaveBeenCalledWith('/api/account', expect.objectContaining({ method: 'DELETE', body: '{}' }))
    expect(outcome).toEqual({ status: 'reauth' })
  })

  it('si la ruta pide volver a entrar, el aviso y su botón llegan a la vista', async () => {
    stubDeleteFetch({ ok: false, json: async () => ({ success: false, details: { reason: 'reauth' } }) })

    const outcome = await deleteAccountRequest(ACCOUNT, 'Bar Pepe', 'No se ha podido borrar la cuenta')
    const html = body('Bar Pepe', dialogStateFromOutcome(outcome) ?? {})

    expect(visibleText(html)).toContain('Por seguridad, para borrar la cuenta hay que volver a entrar')
    expect(visibleText(html)).toContain('Volver a entrar')
  })

  it('si la red se cae, se enseña el mensaje de respaldo en vez de no enseñar nada', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }))

    const outcome = await deleteAccountRequest(ACCOUNT, 'Bar Pepe', 'No se ha podido borrar la cuenta')
    const html = body('Bar Pepe', dialogStateFromOutcome(outcome) ?? {})

    expect(html).toContain('role="alert"')
    expect(visibleText(html)).toContain('Failed to fetch')
  })

  it('con la respuesta en verde el diálogo no enseña error: la cuenta ya no está', async () => {
    stubDeleteFetch({ ok: true, json: async () => ({ success: true, data: {} }) })

    const outcome = await deleteAccountRequest(ACCOUNT, 'Bar Pepe', 'No se ha podido borrar la cuenta')

    expect(dialogStateFromOutcome(outcome)).toBeNull()
  })
})
