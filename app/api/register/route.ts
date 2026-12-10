import { NextRequest } from 'next/server'
import { z } from 'zod'
import bcrypt from 'bcryptjs'
import { apiSuccess, apiError } from '@/lib/api/response'
import { readJson } from '@/lib/api/json'
import { clientPromise } from '@/lib/mongodb/client'
import { isDuplicateKeyError } from '@/lib/mongodb/indexes'
import { privacyConsentFields } from '@/lib/legal/privacy'
import { emailLookup } from '@/lib/auth/email'
import { domainCanReceiveMail } from '@/lib/auth/email-domain'
import { checkRegister, recordRegister, registerIp, sleep } from '@/lib/api/register-limit'

const RegisterSchema = z.object({
  name: z.string().min(1).max(120, 'Name is too long'),
  email: z.email().max(254),
  password: z.string().min(8),
  // The account cannot be created unless the privacy notice was accepted. The
  // form checks the box client-side, but the API cannot trust that: without
  // this literal an anonymous request stored a consent timestamp nobody gave.
  privacyAccepted: z.literal(true),
})

export async function POST(request: NextRequest) {
  const json = await readJson(request)
  if (!json.ok) return apiError('Invalid JSON body', 400)
  const parsed = RegisterSchema.safeParse(json.body)
  if (!parsed.success) return apiError('Validation error', 400, parsed.error.flatten())

  // El alta es anónima y cada petición válida paga un bcrypt de coste 12. La
  // cuota por IP va antes de tocar la base y de hashear: una IP bloqueada no
  // cuesta nada, y los intentos siguientes esperan un retardo creciente.
  const ip = registerIp(request.headers)
  const verdict = checkRegister(ip)
  if (!verdict.allowed) {
    const response = apiError('Too many registration attempts', 429)
    response.headers.set('Retry-After', String(Math.max(1, Math.ceil(verdict.retryAfterMs / 1000))))
    return response
  }
  const delayMs = recordRegister(ip)
  if (delayMs > 0) await sleep(delayMs)

  const client = await clientPromise
  const db = client.db()
  const users = db.collection('users')

  // Antes de hashear y de tocar la base: un dominio que no existe no es de
  // nadie. La cuenta se crea igual con emailVerified en null, porque verificar
  // el buzon exige enviar un token y todavia no hay proveedor de correo.
  if (!(await domainCanReceiveMail(parsed.data.email))) {
    return apiError('Email domain cannot receive messages', 400)
  }

  // El indice unico compara la cadena exacta, asi que dos formas de escribir la
  // misma direccion pasarian como dos cuentas. Se guarda en minusculas y se busca
  // con collation, para encontrar tambien las cuentas antiguas en mayusculas.
  const { filter, options } = emailLookup(parsed.data.email)
  const email = filter.email

  const existing = await users.findOne(filter, options)
  const hashedPassword = await bcrypt.hash(parsed.data.password, 12)

  // Same status and body whether the email is taken or not: answering 409
  // "already registered" let anyone enumerate which addresses have an account.
  // Hashing even when the account exists keeps the response time similar.
  // The real flow needs an email provider (there is none yet) to send a
  // confirmation link, so this endpoint cannot tell a user their account
  // already exists; they find out when signing in.
  if (!existing) {
    try {
      const now = new Date()
      await users.insertOne({
        name: parsed.data.name,
        email,
        password: hashedPassword,
        emailVerified: null,
        onboardingWithoutBusiness: true,
        createdAt: now,
        updatedAt: now,
        // RegisterSchema only lets the request through when privacyAccepted is
        // true, so reaching this insert means the notice was accepted.
        ...privacyConsentFields(now),
      })
    } catch (error) {
      // The unique index on users.email settles this race: two concurrent POSTs
      // both pass the findOne above and only one wins the insert. The loser must
      // land on the same 201 as everyone else, or the status would be a way to
      // ask whether an address has an account. Any other error is a real failure.
      if (!isDuplicateKeyError(error)) throw error
    }
  }

  return apiSuccess({ ok: true }, 201)
}
