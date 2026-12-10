'use client'

import { useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { AuthCard, OAuthButtons } from '@/components/auth/AuthCard'
import { PrivacyConsent } from '@/components/auth/PrivacyConsent'
import { safeReturnPath } from '@/lib/auth/return-path'
import { deletedNoticeKey } from './deleted-notice'
import { useLocale } from '@/lib/i18n/client'

export default function LoginPage() {
  const { t } = useLocale()
  const [consent, setConsent] = useState(false)
  // Tras cerrar la cuenta, el cierre de sesión vuelve aquí con ?deleted=1 (todo
  // borrado) o ?deleted=pending (cuenta cerrada, supresión en curso). Se lee del
  // navegador al montar y no en el servidor, que no ve la query.
  const deletedNotice = useSyncExternalStore(
    () => () => {},
    () => deletedNoticeKey(new URLSearchParams(window.location.search).get('deleted')),
    () => null,
  )
  // Destino tras entrar: el borrado de cuenta pide una reentrada y vuelve a
  // Ajustes. Solo se aceptan rutas internas (lib/auth/return-path.ts).
  const returnTo = useSyncExternalStore(
    () => () => {},
    () => safeReturnPath(new URLSearchParams(window.location.search).get('callbackUrl')),
    () => '/home',
  )

  return (
    <AuthCard
      title={t('auth.login.title')}
      subtitle={t('auth.login.subtitle')}
      footer={<>{t('auth.login.footerQuestion')}<Link href="/register" className="text-link underline-offset-4 can-hover:hover:underline">{t('auth.login.footerLink')}</Link></>}
    >
      {deletedNotice && (
        <p role="status" className="rounded-sm border bg-muted px-3 py-2 text-sm text-foreground">
          {t(deletedNotice)}
        </p>
      )}
      <PrivacyConsent checked={consent} onChange={setConsent} />
      <OAuthButtons
        callbackUrl={returnTo}
        disabled={!consent}
        descriptionId="oauth-consent-hint"
      />
      <p id="oauth-consent-hint" className="text-sm text-body">
        {consent ? t('auth.login.oauthReady') : t('auth.login.oauthNeedsConsent')}
      </p>
    </AuthCard>
  )
}
