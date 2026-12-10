import { createHmac } from 'node:crypto'
import { MongoServerError } from 'mongodb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { issuePrivacyConsent, issuePrivacyNoticeTicket, privacyOAuthAttempt } from './privacy-consent'
import { PRIVACY_CONSENT_MAX_AGE, PRIVACY_NOTICE_VERSION } from './privacy'
import { consumePrivacyConsent, enforcePrivacyAtSignUp, PRIVACY_ACCEPT_PATH, type SignInParams } from './oauth-consent'

const mocks = vi.hoisted(() => ({
  findAccount: vi.fn(),
  findUser: vi.fn(),
  createIndex: vi.fn(),
  insertOne: vi.fn(),
}))

vi.mock('@/lib/mongodb/client', () => ({
  clientPromise: Promise.resolve({ db: () => ({
    collection: (name: string) => {
      if (name === 'accounts') return { findOne: mocks.findAccount }
      if (name === 'users') return { findOne: mocks.findUser }
      if (name === 'privacy_consent_uses') return { createIndex: mocks.createIndex, insertOne: mocks.insertOne }
      throw new Error(`Unexpected collection: ${name}`)
    },
  }) }),
}))

const SECRET = 'fixture-privacy-signing-key'
const STATE = 'state-fixture'
const googleAccount = { provider: 'google', providerAccountId: 'google-sub-1', type: 'oidc' as const }
const signIn = (account: SignInParams['account'] = googleAccount) => enforcePrivacyAtSignUp({
  user: { id: 'provider-sub-1', email: 'ana@example.test' }, account,
})

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', SECRET)
  mocks.findAccount.mockReset().mockResolvedValue(null)
  mocks.findUser.mockReset().mockResolvedValue(null)
  mocks.createIndex.mockResolvedValue('expiresAt_1')
  const used = new Set<string>()
  mocks.insertOne.mockReset().mockImplementation(async ({ _id }) => {
    if (used.has(_id)) throw new MongoServerError({ code: 11000, message: 'Duplicate fixture' })
    used.add(_id)
  })
})
afterEach(() => vi.unstubAllEnvs())

function fromNotice(now = Date.now()) {
  const ticket = issuePrivacyNoticeTicket(now)!
  return { provider: 'google', state: STATE, proof: issuePrivacyConsent(ticket, 'google', STATE, now)! }
}

describe('alta OAuth', () => {
  it('manda a aceptar el aviso a una cuenta nueva sin prueba', async () => {
    expect(await signIn()).toBe(PRIVACY_ACCEPT_PATH)
    expect(await consumePrivacyConsent()).toBeNull()
    expect(mocks.insertOne).not.toHaveBeenCalled()
  })

  it('mantiene el acceso de cuentas existentes y de credenciales', async () => {
    mocks.findAccount.mockResolvedValueOnce({ _id: 'account-fixture' })
    mocks.findUser.mockResolvedValueOnce({ _id: 'user-fixture' })
    expect(await signIn()).toBe(true)
    expect(await signIn()).toBe(true)
    expect(await signIn({ provider: 'credentials', providerAccountId: 'ana@example.test', type: 'credentials' })).toBe(true)
    expect(mocks.insertOne).not.toHaveBeenCalled()
  })

  it('comprueba la prueba contra el state y proveedor del callback', async () => {
    const acceptance = fromNotice()
    expect(await privacyOAuthAttempt.run({ ...acceptance, state: 'another-state' }, signIn)).toBe(PRIVACY_ACCEPT_PATH)
    expect(await privacyOAuthAttempt.run({ ...acceptance, provider: 'github' }, () => consumePrivacyConsent())).toBeNull()
    expect(await privacyOAuthAttempt.run(acceptance, signIn)).toBe(true)
  })

  it('solo una creación puede consumir la aceptación vigente, incluso en paralelo', async () => {
    const now = Date.now()
    const acceptance = fromNotice(now)
    const results = await privacyOAuthAttempt.run(acceptance, () => Promise.all([
      consumePrivacyConsent(), consumePrivacyConsent(),
    ]))
    expect(results).toHaveLength(2)
    expect(results.filter(Boolean)).toEqual([{ privacyAcceptedAt: new Date(now), privacyVersion: PRIVACY_NOTICE_VERSION }])
    expect(results).toContain(null)
  })

  it('rechaza las pruebas caducadas y el formato firmado de la versión anterior', async () => {
    const now = Date.now()
    const expired = fromNotice(now - PRIVACY_CONSENT_MAX_AGE * 1000)
    const oldMac = createHmac('sha256', SECRET).update(`privacy-consent:2026-11-25:${now}`).digest('hex')
    const old = { ...fromNotice(now), proof: `${now}.${oldMac}` }
    expect(await privacyOAuthAttempt.run(expired, signIn)).toBe(PRIVACY_ACCEPT_PATH)
    expect(await privacyOAuthAttempt.run(old, signIn)).toBe(PRIVACY_ACCEPT_PATH)
    expect(mocks.insertOne).not.toHaveBeenCalled()
  })
})
