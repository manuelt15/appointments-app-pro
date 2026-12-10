'use client'

import { useState } from 'react'
import Link from 'next/link'
import { AuthCard, OAuthButtons } from '@/components/auth/AuthCard'
import { PrivacyConsent } from '@/components/auth/PrivacyConsent'
import { useLocale } from '@/lib/i18n/client'

export default function RegisterPage() {
  const { t } = useLocale()
  const [consent, setConsent] = useState(false)

  return (
    <AuthCard
      title={t('auth.register.title')}
      subtitle={t('auth.register.subtitle')}
      footer={<>{t('auth.register.footerQuestion')}<Link href="/login" className="text-link underline-offset-4 can-hover:hover:underline">{t('auth.register.footerLink')}</Link></>}
    >
      <PrivacyConsent checked={consent} onChange={setConsent} />
      <OAuthButtons
        callbackUrl="/business/new"
        disabled={!consent}
        descriptionId="oauth-consent-hint"
      />
      <p id="oauth-consent-hint" className="text-sm text-body">
        {consent ? t('auth.register.oauthReady') : t('auth.register.oauthNeedsConsent')}
      </p>
    </AuthCard>
  )
}
