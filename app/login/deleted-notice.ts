/**
 * El aviso que el login enseña tras cerrar la cuenta, según lo que diga la URL.
 *
 * `deleted=1` solo se pone cuando el borrado terminó entero (la ruta responde
 * 200). Si la supresión quedó pendiente, la ruta responde 409 y el cierre de
 * sesión vuelve con `deleted=pending`: ahí decir «tus datos ya no están» sería
 * mentir sobre datos personales que todavía pueden estar.
 *
 * Cualquier otro valor no pinta nada: un parámetro inventado no inventa un
 * aviso.
 */
export type DeletedNoticeKey = 'auth.accountDeleted' | 'auth.accountDeletionPending'

export function deletedNoticeKey(value: string | null): DeletedNoticeKey | null {
  if (value === '1') return 'auth.accountDeleted'
  if (value === 'pending') return 'auth.accountDeletionPending'
  return null
}
