/**
 * Version of the privacy notice a user accepts when creating an account.
 * Bump it when the notice changes so the accepted version stays on record.
 * The public notice (app/privacy/page.tsx) shows the matching "last updated" date.
 */
export const PRIVACY_NOTICE_VERSION = '2026-12-10'

/**
 * Short-lived, HttpOnly receipt bound to one Auth.js OAuth attempt.
 */
export const PRIVACY_CONSENT_COOKIE = 'oauth_privacy_consent'

export const PRIVACY_CONSENT_MAX_AGE = 600

export function privacyConsentFields(now: Date = new Date()) {
  return {
    privacyAcceptedAt: now,
    privacyVersion: PRIVACY_NOTICE_VERSION,
  }
}
