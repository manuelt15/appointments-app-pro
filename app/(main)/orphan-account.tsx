'use client'

import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/lib/i18n/client'
import { useSessionSignOut } from '@/lib/auth/use-session-sign-out'
import { DeleteAccountSection } from './settings/delete-account'

/**
 * La pantalla de la cuenta huérfana: el negocio ya no está y solo queda
 * terminarse de cerrar la cuenta.
 *
 * Sin salida, quien no quiera borrarla —o a quien el borrado le falle— se
 * quedaba encerrado: el armazón normal no se pinta (no hay negocio al que
 * volver) y esta pantalla era lo único que había. Por eso lleva cerrar sesión a
 * la vista y un enlace al aviso de privacidad, que se sirve fuera del área
 * privada y no exige negocio.
 */
export function OrphanAccountScreen() {
  const { t } = useLocale()
  const { signOutConfirmed, signingOut, failed } = useSessionSignOut()

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold tracking-[-0.02em]">{t('settings.account.orphanTitle')}</h1>
      <DeleteAccountSection />
      <footer className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t pt-4">
        <Button
          type="button"
          variant="outline"
          disabled={signingOut}
          onClick={() => void signOutConfirmed({ callbackUrl: '/login' })}
        >
          {t('nav.signOut')}
        </Button>
        {failed && <p role="alert" className="text-sm text-destructive">{t('nav.signOutFailed')}</p>}
        <Link
          href="/privacy"
          className="rounded-sm text-sm text-link underline-offset-4 outline-none can-hover:hover:underline focus-visible:ring-3 focus-visible:ring-ring/30"
        >
          {t('settings.account.orphanLeave')}
        </Link>
      </footer>
    </div>
  )
}
