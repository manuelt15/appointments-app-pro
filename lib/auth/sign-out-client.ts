/**
 * Cierre de sesión desde la interfaz: primero la revocación en el servidor y
 * solo si se confirma, la salida del navegador. Si el servidor no puede apuntar
 * la revocación (o no hay red), no se cierra y el llamador avisa al usuario: una
 * copia del token seguiría valiendo y no se le puede acreditar un cierre.
 */
export async function signOutWithRevocation(deps: {
  revoke: () => Promise<boolean>
  signOut: () => Promise<unknown>
}): Promise<'signed-out' | 'failed'> {
  let revoked = false
  try {
    revoked = await deps.revoke()
  } catch {
    revoked = false
  }
  if (!revoked) return 'failed'
  await deps.signOut()
  return 'signed-out'
}

/** `POST /api/session/logout` (mismo origen: el navegador envía `Origin`). */
export async function requestSessionRevocation(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const response = await fetchImpl('/api/session/logout', { method: 'POST', credentials: 'same-origin' })
  return response.ok
}
