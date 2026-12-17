import { ObjectId } from 'mongodb'
import { randomUUID } from 'node:crypto'
import type { NextAuthConfig } from 'next-auth'
import { clientPromise } from '@/lib/mongodb/client'
import { hasLiveSession } from '@/lib/auth/session-lifetime'
import { isSessionRevoked } from '@/lib/auth/revoked-sessions'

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
  previousOAuthUser?: { id: string; authAt?: number; sid?: string },
  isLinkFlow = false,
) {
  if (user) {
    token.id = user.id
    // Auth.js NO distingue un vínculo de un login en los parámetros del callback:
    // `callback/index.js:84` pasa `trigger: isNewUser ? "signUp" : "signIn"` y la
    // rama de vínculo devuelve `isNewUser` en false (`handle-login.js:32,212`),
    // igual que un login de cuenta existente (`handle-login.js:199`). Lo único que
    // lo marca es que la petición traía una cookie de sesión que decodifica a un
    // usuario existente (`handle-login.js:34–40`): `isLinkFlow` lo informa
    // auth.ts a partir de esa cookie.
    // Auth.js pasa `user` tanto en un inicio de sesión real como en la
    // continuación de un VÍNCULO OAuth sobre la sesión viva. Si hay una sesión
    // previa validada del mismo usuario (con sid y authAt), es una continuación:
    // se conservan el MISMO `sid` y el mismo `authAt`, así revocar la sesión
    // continuada revoca también cualquier copia de la cookie anterior al
    // vínculo, y vincular no alarga la vida absoluta. Solo un inicio real
    // estrena `sid`, y solo aquí: una renovación nunca lo crea ni lo cambia
    // (dos renovaciones concurrentes no pueden dar dos `sid`). No se usa `jti`:
    // Auth.js lo regenera cada vez que reescribe la cookie.
    const continuation =
      previousOAuthUser !== undefined &&
      previousOAuthUser.id === user.id &&
      typeof previousOAuthUser.authAt === 'number' &&
      typeof previousOAuthUser.sid === 'string' &&
      previousOAuthUser.sid.length > 0
    // Un vínculo ya está persistido cuando se llega aquí. Si no se puede
    // demostrar que la sesión previa es del mismo usuario y sigue viva
    // (revocación intercalada, fallo de lectura, otro usuario), NO se sella una
    // identidad nueva para una sesión vinculada: sin sesión, y el usuario
    // vuelve a iniciar sesión (la cuenta ya queda vinculada).
    if (isLinkFlow && !continuation) return null
    token.sid = continuation ? previousOAuthUser.sid : randomUUID()
    token.authAt = continuation ? previousOAuthUser.authAt : Date.now()
  }
  // Only present at sign-in; kept in the token so the UI can say how the user signed in.
  if (account) token.provider = account.provider

  // Forma y edad: sin `sid` o sin inicio (token anterior a la revocación) el
  // usuario vuelve a iniciar sesión una vez; pasada la vida absoluta (inicio +
  // vida máxima) también, aunque el proxy de edge haya renovado la cookie.
  if (!hasLiveSession(token)) return null
  // Sesión cerrada a propósito: solo esa, las demás del mismo usuario siguen.
  // Primero y por `_id`: es la consulta más barata y, si está revocada, no hace
  // falta mirar la cuenta. Un `sid` recién sellado no puede estar revocado.
  if (!user && (await isSessionRevoked(token.sid as string))) return null

  if (typeof token.id === 'string' && !(await userStillExists(token.id))) return null

  return token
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
