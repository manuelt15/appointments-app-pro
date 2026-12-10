'use client'

import { useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { AuthCard, OAuthButtons } from '@/components/auth/AuthCard'
import { PrivacyConsent } from '@/components/auth/PrivacyConsent'
import { useLocale } from '@/lib/i18n/client'

export default function RegisterPage() {
  const { t } = useLocale()
  const [consent, setConsent] = useState(false)

  function handleConsentChange(checked: boolean) {
    setConsent(checked)
    // The OAuth callback runs as its own server request and cannot see this
    // checkbox, so the acceptance travels in a short-lived cookie.
    if (!checked) void fetch('/api/privacy-consent', { method: 'DELETE' }).catch(() => {})
  }

  async function ensureConsentCookie() {
    try {
      const response = await fetch('/api/privacy-consent', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accepted: consent }),
      })
      if (!response.ok) throw new Error('Consent not saved')
      return true
    } catch {
      toast.error(t('auth.consentError'))
      return false
    }
  }

  return (
    <AuthCard
      title={t('auth.register.title')}
      subtitle={t('auth.register.subtitle')}
      footer={<>{t('auth.register.footerQuestion')}<Link href="/login" className="text-link underline-offset-4 can-hover:hover:underline">{t('auth.register.footerLink')}</Link></>}
    >
      <PrivacyConsent checked={consent} onChange={handleConsentChange} />
      <OAuthButtons
        callbackUrl="/business/new"
        disabled={!consent}
        descriptionId="oauth-consent-hint"
        beforeSignIn={ensureConsentCookie}
      />
      <p id="oauth-consent-hint" className="text-sm text-body">
        {consent ? t('auth.register.oauthReady') : t('auth.register.oauthNeedsConsent')}
      </p>
    </AuthCard>
  )
}
