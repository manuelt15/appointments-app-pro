'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import Link from 'next/link'
import { signOut } from 'next-auth/react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingState } from '@/components/ui/loading-state'
import { matchesBusinessName } from '@/lib/account/confirmation'
import { useLocale } from '@/lib/i18n/client'
import { useSessionSignOut } from '@/lib/auth/use-session-sign-out'

export type AccountSummary = {
  /** `null` cuando la cuenta no tiene negocio: no hay nombre que confirmar. */
  name: string | null
  employees: number
  shifts: number
  /** El negocio existió y ya no está: solo queda cerrar la cuenta. */
  orphan?: boolean
  onboardingWithoutBusiness?: boolean
}

/**
 * Lo que el diálogo enseña y decide, sin Radix de por medio: así el orden del
 * aviso y el estado del botón se pueden probar tal cual se montan.
 */
export function DeleteAccountDialogBody({
  account,
  loadError,
  confirmName,
  onConfirmNameChange,
  onCancel,
  onConfirm,
  deleting,
  error,
  reauth,
  onReauth,
  pending,
  inputRef,
}: {
  account: AccountSummary | null
  loadError: boolean
  confirmName: string
  onConfirmNameChange: (value: string) => void
  onCancel: () => void
  onConfirm: () => void
  deleting: boolean
  error: string
  reauth: boolean
  onReauth: () => void
  /** La cuenta quedó cerrada y la supresión se termina fuera de esta pantalla. */
  pending: boolean
  inputRef: RefObject<HTMLInputElement | null>
}) {
  const { t } = useLocale()
  // Sin negocio no hay nombre que comparar: el botón se activa solo.
  const matches = account
    ? account.orphan === true || (account.name !== null && matchesBusinessName(account.name, confirmName))
    : false

  return (
    <>
      <div className="space-y-3">
        <h3 className="text-sm font-medium">{t('settings.account.whatGoesTitle')}</h3>
        <p className="text-sm text-body">{t('settings.account.whatGoesBody')}</p>
        {loadError ? (
          <p role="alert" className="text-sm text-destructive">{t('settings.account.loadError')}</p>
        ) : account ? (
          <>
            {account.orphan && !account.onboardingWithoutBusiness && <p className="text-sm text-body">{t('settings.account.orphanLine')}</p>}
            <ul className="space-y-1 text-sm text-body">
              <li>{t('settings.account.whatGoesEmployees', { count: account.employees })}</li>
              <li>{t('settings.account.whatGoesShifts', { count: account.shifts })}</li>
            </ul>
          </>
        ) : (
          <LoadingState label={t('settings.account.loading')} />
        )}
      </div>

      <div className="space-y-1">
        <h3 className="text-sm font-medium">{t('settings.account.whatStaysTitle')}</h3>
        <p className="text-sm text-body">{t('settings.account.whatStaysBody')}</p>
      </div>

      {/* Huérfana: el registro se fue con el negocio, así que aquí no hay nada
          que descargar y el aviso normal sería una promesa sin puerta. Con
          negocio, el aviso y su enlace al historial se quedan como estaban.
          Empleados y turnos sí siguen en la huérfana hasta que el `DELETE`
          los borre, y eso lo cuentan las líneas de arriba. */}
      <div className="space-y-2 rounded-md border border-warning/40 bg-warning/10 p-3">
        {account?.orphan ? (
          <p className="text-sm text-body">{t(account.onboardingWithoutBusiness ? 'settings.account.recordNoBusiness' : 'settings.account.recordOrphan')}</p>
        ) : (
          <>
            <h3 className="text-sm font-medium">{t('settings.account.recordTitle')}</h3>
            <p className="text-sm text-body">{t('settings.account.recordBody')}</p>
            <Link
              href="/history"
              className="rounded-sm text-sm text-link underline-offset-4 outline-none can-hover:hover:underline focus-visible:ring-3 focus-visible:ring-ring/30"
            >
              {t('settings.account.recordLink')}
            </Link>
          </>
        )}
      </div>

      {/* La cuenta huérfana se cierra sin escribir nada: no hay nombre que comparar. */}
      {!account?.orphan && (
        <div className="space-y-2">
          <Label htmlFor="delete-account-confirm">{t('settings.account.confirmLabel')}</Label>
          <Input
            id="delete-account-confirm"
            ref={inputRef}
            value={confirmName}
            onChange={(event) => onConfirmNameChange(event.target.value)}
            autoComplete="off"
            aria-describedby={account ? 'delete-account-confirm-hint' : undefined}
          />
          {account && (
            <p id="delete-account-confirm-hint" className="text-sm text-body">
              {t('settings.account.confirmHint', { name: account.name ?? '' })}
            </p>
          )}
        </div>
      )}

      {reauth && (
        <div className="space-y-2 rounded-md border border-warning/40 bg-warning/10 p-3">
          <p className="text-sm text-body">{t('settings.account.reauthBody')}</p>
          <Button type="button" variant="outline" onClick={onReauth} disabled={deleting}>
            {t('settings.account.reauthAction')}
          </Button>
        </div>
      )}

      {pending && (
        <div className="space-y-2 rounded-md border border-warning/40 bg-warning/10 p-3">
          {/* Sin plazo y sin «datos borrados»: la cuenta está cerrada, pero el
              borrado de los datos lo termina el cron y puede quedar pendiente
              de revisión. Prometer más sería mentir. */}
          <p role="status" className="text-sm text-body">{t('settings.account.deletionPending')}</p>
        </div>
      )}

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={deleting}>
          {t('common.cancel')}
        </Button>
        <Button type="button" variant="destructive" onClick={onConfirm} disabled={!matches || deleting || loadError || pending}>
          {deleting ? t('settings.account.deleting') : t('settings.account.confirm')}
        </Button>
      </DialogFooter>
    </>
  )
}

/**
 * Lo que la ruta responde, traducido a lo que el diálogo tiene que hacer.
 *
 * No toca estado a propósito: así el camino del fallo se puede ejecutar de
 * verdad —con su `fetch` y su respuesta— y comprobar que llega a la vista, que
 * es justo lo que se rompía cuando un `return` se comía el error.
 */
export type DeleteOutcome =
  | { status: 'deleted' }
  | { status: 'reauth' }
  /** La cuenta quedó cerrada, pero el borrado de los datos no se ha terminado. */
  | { status: 'pending' }
  | { status: 'error'; message: string }

export async function deleteAccountRequest(
  account: AccountSummary,
  confirmName: string,
  fallbackMessage: string,
): Promise<DeleteOutcome> {
  try {
    const response = await fetch('/api/account', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(account.orphan ? {} : { confirmName }),
    })
    const data = await response.json().catch(() => null)
    if (response.ok) return { status: 'deleted' }
    // La ruta exige haberse autenticado hace menos de diez minutos. No es un
    // fallo: es una vuelta a entrar, y se explica en vez de escupir el error.
    if (data?.details?.reason === 'reauth') return { status: 'reauth' }
    // La cuenta se ha cerrado pero la supresión no ha podido terminarse (cuenta
    // antigua sin `businessId`, o un paso que falló). No es «borrado»: decirlo
    // sería mentir sobre datos personales que pueden seguir ahí.
    if (data?.details?.reason === 'deletion-pending') return { status: 'pending' }
    return { status: 'error', message: data?.error ?? fallbackMessage }
  } catch (failure) {
    return { status: 'error', message: failure instanceof Error ? failure.message : fallbackMessage }
  }
}

/** Lo que el diálogo enseña con ese resultado; `null` cuando la cuenta ya no está. */
export function dialogStateFromOutcome(
  outcome: DeleteOutcome,
): { error: string; reauth: boolean; pending: boolean } | null {
  if (outcome.status === 'deleted') return null
  if (outcome.status === 'reauth') return { error: '', reauth: true, pending: false }
  if (outcome.status === 'pending') return { error: '', reauth: false, pending: true }
  return { error: outcome.message, reauth: false, pending: false }
}

/**
 * El aviso que va bajo el botón. En la huérfana el registro se fue con el
 * negocio, así que pedir la descarga contradiría al diálogo —que ya dice que no
 * queda nada— justo antes de abrirlo, y en un enlace que no lleva a ninguna
 * parte. Con negocio se queda la frase de siempre.
 *
 * Se separa del `fetch` para poder montarlo con cada cuenta y comprobar la
 * frase tal cual se lee.
 */
export function DeleteAccountOpenHint({ account }: { account: AccountSummary | null }) {
  const { t } = useLocale()

  return (
    <p className="max-w-prose text-sm text-body">
      {t(account?.onboardingWithoutBusiness ? 'settings.account.recordNoBusiness' : account?.orphan ? 'settings.account.recordOrphan' : 'settings.account.openHint')}
    </p>
  )
}

export function DeleteAccountSection({ returnTo = '/settings' }: { returnTo?: '/settings' | '/business/new' } = {}) {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const [account, setAccount] = useState<AccountSummary | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [confirmName, setConfirmName] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const [reauth, setReauth] = useState(false)
  const [pending, setPending] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  // Volver a entrar es una salida de sesión VIVA: pasa por la revocación
  // confirmada. Los `signOut` de más abajo (tras marcar o borrar la cuenta) no:
  // ahí la identidad ya está invalidada y basta el directo.
  const { signOutConfirmed, signingOut } = useSessionSignOut()

  useEffect(() => {
    const controller = new AbortController()

    async function load() {
      try {
        const response = await fetch('/api/account', { signal: controller.signal })
        if (!response.ok) throw new Error('account')
        const data = await response.json()
        setAccount({
          name: data.data.name,
          employees: data.data.employees,
          shifts: data.data.shifts,
          orphan: data.data.orphan === true,
          onboardingWithoutBusiness: data.data.onboardingWithoutBusiness === true,
        })
      } catch (loadFailure) {
        if (loadFailure instanceof DOMException && loadFailure.name === 'AbortError') return
        setLoadError(true)
      }
    }

    load()
    return () => controller.abort()
  }, [])

  function openDialog() {
    setConfirmName('')
    setError('')
    setReauth(false)
    setOpen(true)
  }

  async function deleteAccount() {
    if (!account) return
    // Huérfana: no hay nombre que comparar. Con negocio, tiene que coincidir.
    if (!account.orphan && !matchesBusinessName(account.name ?? '', confirmName)) return
    setDeleting(true)
    setError('')
    setReauth(false)
    setPending(false)

    // Un borrado que falla tiene que verse: el resultado se traduce a lo que el
    // diálogo enseña, y solo se cierra la sesión cuando la cuenta ya no está.
    const next = dialogStateFromOutcome(
      await deleteAccountRequest(account, confirmName, t('settings.account.deleteError')),
    )
    if (next) {
      setError(next.error)
      setReauth(next.reauth)
      setPending(next.pending)
      setDeleting(false)

      // Supresión pendiente: la cuenta ya está cerrada y no hay nada más que
      // hacer aquí. Se cierra la sesión y se vuelve al login con el aviso
      // verdadero, en vez de dejar una sesión que ya no vale para nada.
      if (next.pending) {
        await signOut({ callbackUrl: '/login?deleted=pending' }).catch(() => {})
      }
      return
    }

    // La sesión se cierra con la cuenta: ya no hay usuario al que volver. Si
    // cerrarla falla, se dice: el botón no puede quedarse colgado en «Borrando…»
    // con la cuenta ya borrada.
    try {
      await signOut({ callbackUrl: '/login?deleted=1' })
    } catch {
      setError(t('settings.account.deleteError'))
      setDeleting(false)
    }
  }

  // Se cierra la sesión para volver a entrar de verdad: el proxy manda a /home
  // a quien ya tiene sesión y, sin cerrarla, /login nunca pediría la contraseña.
  // Al entrar, se vuelve a la pantalla desde la que se pidió la supresión.
  function reauthenticate() {
    void signOutConfirmed({ callbackUrl: `/login?callbackUrl=${returnTo}` }).then((result) => {
      if (result === 'failed') setError(t('nav.signOutFailed'))
    })
  }

  return (
    <section
      aria-labelledby="delete-account-title"
      className="mt-6 space-y-4 rounded-lg border border-destructive/40 bg-card p-5 sm:p-6"
    >
      <div className="space-y-2">
        <h2 id="delete-account-title" className="text-base font-semibold">
          {t('settings.account.title')}
        </h2>
        <p className="max-w-prose text-sm text-body">{t('settings.account.intro')}</p>
      </div>
      <div className="space-y-2">
        <Button
          type="button"
          variant="outline"
          className="border-destructive text-destructive can-hover:hover:bg-destructive/10"
          onClick={openDialog}
        >
          {t('settings.account.open')}
        </Button>
        <DeleteAccountOpenHint account={account} />
      </div>

      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!deleting) setOpen(nextOpen)
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          // El foco entra en el campo del nombre, nunca en el botón que borra.
          onOpenAutoFocus={(event) => {
            if (inputRef.current) {
              event.preventDefault()
              inputRef.current?.focus()
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('settings.account.dialogTitle')}</DialogTitle>
            <DialogDescription>{t('settings.account.dialogDescription')}</DialogDescription>
          </DialogHeader>
          <DeleteAccountDialogBody
            account={account}
            loadError={loadError}
            confirmName={confirmName}
            onConfirmNameChange={setConfirmName}
            onCancel={() => setOpen(false)}
            onConfirm={deleteAccount}
            deleting={deleting || signingOut}
            error={error}
            reauth={reauth}
            onReauth={reauthenticate}
            pending={pending}
            inputRef={inputRef}
          />
        </DialogContent>
      </Dialog>
    </section>
  )
}
