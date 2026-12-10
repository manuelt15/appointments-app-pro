import { ObjectId } from 'mongodb'
import { clientPromise } from '@/lib/mongodb/client'

/**
 * La colección `users` no es un modelo de Mongoose: la escribe el adaptador de
 * NextAuth directamente con el driver. Además de los campos del adaptador
 * (`name`, `email`, `image`, `password`…), guarda una copia de qué negocio es
 * suyo:
 *
 *   users.businessId  string | ausente — el `_id` del `Business` del dueño.
 *
 * Es una copia denormalizada a propósito. El borrado de cuenta tiene que
 * alcanzar empleados, turnos, candados y claves aunque el documento del negocio
 * ya no exista (se borró a mano, o un intento anterior murió a mitad): sin esta
 * copia no hay `businessId` que usar y esos datos quedan para siempre, con sus
 * claves de API todavía válidas.
 *
 * La escribe `app/api/business/route.ts` al crear el negocio, que es el único
 * sitio donde nace uno. Las cuentas anteriores a este campo se rellenan con
 * `scripts/backfill-user-business-id.mjs`, que lo resuelve por `ownerId`.
 */

/** El adaptador guarda `_id` como ObjectId; la sesión entrega el mismo id como cadena. */
export function accountId(id: string): ObjectId | string {
  return ObjectId.isValid(id) ? new ObjectId(id) : id
}

export type UserAccountState = {
  _id: ObjectId | string
  businessId?: string
  onboardingWithoutBusiness?: boolean
  deletionStartedAt?: Date
}

export async function userAccountState(userId: string) {
  const client = await clientPromise
  return client.db().collection<UserAccountState>('users').findOne(
    { _id: accountId(userId) },
    { projection: { businessId: 1, onboardingWithoutBusiness: 1 } },
  )
}

/** El negocio que la cuenta tiene anotado, si lo tiene. */
export async function userBusinessId(userId: string): Promise<string | null> {
  return (await userAccountState(userId))?.businessId ?? null
}
