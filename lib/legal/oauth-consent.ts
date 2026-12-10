import { MongoServerError } from 'mongodb'
import type { NextAuthConfig } from 'next-auth'
import { clientPromise } from '@/lib/mongodb/client'
import { privacyConsentFields } from './privacy'
import { readPrivacyConsent } from './privacy-consent'

export type SignInParams = Parameters<NonNullable<NonNullable<NextAuthConfig['callbacks']>['signIn']>>[0]
export const PRIVACY_ACCEPT_PATH = '/privacy/accept'

/** Existing accounts keep entering; a new account needs a proof for this callback. */
export async function enforcePrivacyAtSignUp({ user, account }: SignInParams): Promise<boolean | string> {
  if (!account || account.provider === 'credentials') return true
  if (readPrivacyConsent(account.provider)) return true

  const db = (await clientPromise).db()
  const { provider, providerAccountId } = account
  if (await db.collection('accounts').findOne({ provider, providerAccountId }, { projection: { _id: 1 } })) return true
  if (user.email && await db.collection('users').findOne({ email: user.email }, { projection: { _id: 1 } })) return true

  return PRIVACY_ACCEPT_PATH
}

let expiryIndex: Promise<string> | undefined

/** Called only by the adapter before insertion, not when an existing user signs in. */
export async function consumePrivacyConsent() {
  const accepted = readPrivacyConsent()
  if (!accepted) return null

  const uses = (await clientPromise).db().collection<{ _id: string; expiresAt: Date }>('privacy_consent_uses')
  await (expiryIndex ??= uses.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch((error) => {
    expiryIndex = undefined
    throw error
  }))
  try {
    // Mongo's unique _id arbitrates callbacks across instances and also binds
    // two starts from the same notice to a single possible account creation.
    await uses.insertOne({ _id: accepted.nonce, expiresAt: accepted.expiresAt })
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) return null
    throw error
  }
  return privacyConsentFields(accepted.acceptedAt)
}
