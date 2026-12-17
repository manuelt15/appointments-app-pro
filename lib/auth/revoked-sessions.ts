import { clientPromise } from '@/lib/mongodb/client'
import { hasLiveSession, revocationEndsAt } from '@/lib/auth/session-lifetime'

// Sesiones cerradas a propósito. `_id` es el `sid` del token, así que revocar
// dos veces la misma sesión es idempotente. La fila solo guarda `sid` y
// `expiresAt`: no lleva identidad, porque buscar por `sid` no la necesita y la
// supresión de cuenta no borraría un dato que no cuelga de `users`.
const REVOKED_SESSIONS_COLLECTION = 'revokedsessions'
const TTL_INDEX_NAME = 'revokedsessions_expiresAt_ttl'

interface RevokedSessionRow {
  _id: string
  expiresAt: Date
}

let indexReady: Promise<void> | null = null

/**
 * Instala el índice TTL de `revokedsessions` desde el propio camino que escribe
 * y lee la revocación, una vez por proceso. Es idempotente en Mongo (mismo
 * nombre y mismas opciones no hace nada) y NO bloquea: si falla, se registra y
 * se reintenta en el siguiente uso. Sin el índice la lista sigue siendo
 * correcta (el callback `jwt` rechaza por edad igualmente), solo no se purga.
 */
async function ensureTtlIndex(): Promise<void> {
  if (!indexReady) {
    indexReady = (async () => {
      const client = await clientPromise
      await client
        .db()
        .collection<RevokedSessionRow>(REVOKED_SESSIONS_COLLECTION)
        .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: TTL_INDEX_NAME })
    })().then(
      () => undefined,
      (error: unknown) => {
        indexReady = null
        console.error('No se pudo asegurar el índice TTL de revokedsessions', error)
      },
    )
  }
  await indexReady
}

async function revokedCollection() {
  const client = await clientPromise
  return client.db().collection<RevokedSessionRow>(REVOKED_SESSIONS_COLLECTION)
}

/** ¿Está esta sesión apuntada como revocada? Una consulta por `_id`. */
export async function isSessionRevoked(sid: string): Promise<boolean> {
  await ensureTtlIndex()
  const row = await (await revokedCollection()).findOne({ _id: sid }, { projection: { _id: 1 } })
  return row !== null
}

/**
 * Apunta SOLO esta sesión como revocada, hasta el final de su vida absoluta
 * (inicio + vida máxima + tolerancia de Auth.js), no hasta `ahora + vida`: una
 * cookie renovada no puede sobrevivir a su fila.
 *
 * Rechaza si no puede escribir: quien llama (`POST /api/session/logout`) tiene
 * que poder decirle al usuario que el cierre no se ha completado en el
 * servidor. Un token sin `sid` o sin inicio, o ya caducado, no necesita fila:
 * el callback `jwt` ya lo rechaza, así que no hay nada que revocar.
 */
export async function revokeSession(token: unknown): Promise<void> {
  const { sid, authAt } = (token ?? {}) as { sid?: unknown; authAt?: unknown }
  if (typeof sid !== 'string' || typeof authAt !== 'number') return
  if (!hasLiveSession({ sid, authAt })) return
  await ensureTtlIndex()
  await (await revokedCollection()).updateOne(
    { _id: sid },
    { $setOnInsert: { expiresAt: new Date(revocationEndsAt(authAt)) } },
    { upsert: true },
  )
}

/**
 * `events.signOut` de `auth.ts`: segunda red. La que da resultado al usuario es
 * `POST /api/session/logout`; este evento cubre un cierre que no pase por ella
 * (otro cliente, `signOut()` directo). Auth.js captura y registra el error de
 * un evento y borra la cookie igualmente, así que aquí no se puede avisar a
 * nadie: por eso no es la vía principal.
 */
export async function revokeSessionOnSignOut(message: object): Promise<void> {
  await revokeSession((message as { token?: unknown }).token)
}
