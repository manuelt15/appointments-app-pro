import { ObjectId } from 'mongodb'
import { randomUUID } from 'node:crypto'
import type { NextAuthConfig } from 'next-auth'
import { clientPromise } from '@/lib/mongodb/client'
import { SESSION_MAX_AGE_SECONDS } from '@/lib/auth/session-lifetime'

// Colección de `RevokedSession` (lib/mongodb/models/RevokedSession.ts).
const REVOKED_SESSIONS_COLLECTION = 'revokedsessions'

type JwtParams = Parameters<NonNullable<NonNullable<NextAuthConfig['callbacks']>['jwt']>>[0]
type SessionParams = Parameters<NonNullable<NonNullable<NextAuthConfig['callbacks']>['session']>>[0]

export function hasRecentAuthentication(authAt: unknown): boolean {
  const now = Date.now()
  return typeof authAt === 'number' && authAt <= now && now - authAt <= 10 * 60 * 1000
}

/**
 * ¿Sigue existiendo la cuenta de acceso?
 *
 * La sesión es un JWT firmado (`auth.config.ts`), así que sin esta consulta un
 * token ya emitido seguiría valiendo después de borrar la cuenta: el usuario
 * volvería a entrar y podría crear un negocio con su identificador, resucitando
 * la cuenta que acababa de borrarse.
 *
 * Coste aceptado a conciencia: una consulta por petición autenticada, por el
 * índice primario de `users` (`_id`), con proyección de `_id` para no traer el
 * documento. No hay caché de proceso a propósito: una caché sobreviviría al
 * borrado durante su ventana de validez, que es justo el agujero que se cierra.
 *
 * `users._id` lo escribe el adaptador de NextAuth como ObjectId, pero las
 * cuentas dadas de alta con contraseña comparten la misma forma (`_id.toString()`
 * al iniciar sesión), y un id que no sea un ObjectId no puede existir en la
 * colección: se busca tal cual y no se encuentra.
 *
 * Una cuenta marcada en supresión (`users.deletionStartedAt`) cuenta como
 * inexistente aunque su fila siga ahí: la marca es la que corta el acceso, y se
 * escribe antes de borrar nada para que la limpieza pendiente pueda terminar
 * después. Sin esto, el acceso dependería de que el borrado completo llegue al
 * final, que es justo lo que no se puede prometer.
 */
export async function userStillExists(userId: string): Promise<boolean> {
  const client = await clientPromise
  const _id: ObjectId | string = ObjectId.isValid(userId) ? new ObjectId(userId) : userId
  const row = await client
    .db()
    .collection<{ _id: ObjectId | string; deletionStartedAt?: Date }>('users')
    .findOne({ _id, deletionStartedAt: { $exists: false } }, { projection: { _id: 1 } })
  return row !== null
}

/**
 * `callbacks.jwt` de `auth.ts`. Sustituye al de `auth.config.ts`, que sigue
 * siendo el único que carga el proxy de edge: aquel no puede consultar la base
 * de datos, este es el sitio donde ya hay Mongo y donde se resuelve la sesión
 * de servidor.
 *
 * Devolver `null` no es un adorno: Auth.js limpia la cookie de sesión y deja
 * `auth()` sin sesión, así que toda ruta que ya exigía `session.user.id`
 * responde 401 sin tocar ninguna ruta, y el layout de `(main)` manda al login
 * a través de `app/api/session/expired`, que borra la cookie muerta (un
 * componente de servidor no puede hacerlo y el proxy la resucitaría).
 */
export async function jwtWithExistenceCheck(
  { token, user, account }: JwtParams,
  previousOAuthUser?: { id: string; authAt?: number },
) {
  if (user) {
    token.id = user.id
    // Identificador propio de ESTA sesión. No se usa `jti`: Auth.js lo vuelve a
    // generar cada vez que reescribe la cookie, así que una copia hecha antes
    // de la última renovación llevaría un `jti` distinto al que se revoca.
    token.sid = randomUUID()
    // Una vuelta OAuth sobre la misma cuenta puede ser una vinculación, no
    // una autenticación nueva. Auth.js entrega `user` en los dos casos.
    token.authAt = previousOAuthUser && previousOAuthUser.id === user.id
      ? previousOAuthUser.authAt
      : Date.now()
  }
  // Only present at sign-in; kept in the token so the UI can say how the user signed in.
  if (account) token.provider = account.provider

  // Sesión cerrada a propósito (events.signOut en auth.ts): solo esa, otras
  // sesiones del mismo usuario siguen. Primero y por `_id`: es la consulta más
  // barata y, si está revocada, no hace falta mirar la cuenta.
  if (typeof token.sid === 'string' && !user && (await isSessionRevoked(token.sid))) return null
  // Token anterior a `sid`: sigue valiendo hasta caducar (no se fuerza un nuevo
  // inicio a todos los usuarios) y recibe aquí su sid, así que desde su próxima
  // renovación ya se puede cerrar. Una copia de antes de esta renovación no es
  // revocable: caduca como mucho en SESSION_MAX_AGE_SECONDS.
  if (typeof token.id === 'string' && typeof token.sid !== 'string') token.sid = randomUUID()

  if (typeof token.id === 'string' && !(await userStillExists(token.id))) return null

  return token
}

export async function revokeSessionOnSignOut(message: object): Promise<void> {
  const token = (message as { token?: { id?: unknown; sid?: unknown } | null }).token
  if (typeof token?.sid !== 'string') return
  const client = await clientPromise
  await client
    .db()
    .collection<{ _id: string; userId?: string; expiresAt: Date }>(REVOKED_SESSIONS_COLLECTION)
    .updateOne(
      { _id: token.sid },
      {
        $setOnInsert: {
          userId: typeof token.id === 'string' ? token.id : undefined,
          expiresAt: new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000),
        },
      },
      { upsert: true },
    )
}

async function isSessionRevoked(sid: string): Promise<boolean> {
  const client = await clientPromise
  const row = await client
    .db()
    .collection<{ _id: string }>(REVOKED_SESSIONS_COLLECTION)
    .findOne({ _id: sid }, { projection: { _id: 1 } })
  return row !== null
}

/**
 * `callbacks.session` de `auth.ts`: compone el de `auth.config.ts` (que sigue
 * siendo el del proxy de edge) y expone la antigüedad de la sesión.
 *
 * `authAt` solo existe en el token que sella el callback `jwt` al iniciar
 * sesión. Un token emitido antes de este campo no puede demostrar su edad, así
 * que la sesión sale sin `authAt` y el borrado de cuenta lo trata como no
 * reciente.
 */
export function sessionWithAuthAge({ session, token }: SessionParams) {
  if (token.id) session.user.id = token.id as string
  if (token.provider) session.user.provider = token.provider as string
  if (typeof token.authAt === 'number') session.user.authAt = token.authAt
  return session
}
