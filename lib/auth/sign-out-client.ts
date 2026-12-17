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
  // Si falla el segundo paso (navegación o limpieza del cliente) tampoco se
  // propaga: el llamador recibe `failed` y el botón sigue usable.
  try {
    await deps.signOut()
  } catch {
    return 'failed'
  }
  return 'signed-out'
}

/**
 * Lógica común de todos los botones de cerrar sesión viva (Sidebar, cuenta
 * huérfana, volver a entrar): marca «cerrando», revoca y sale, y si algo falla
 * deja el botón usable y activa el aviso. Con éxito el botón se queda en
 * «cerrando» porque el navegador está saliendo de la página.
 */
export async function runSignOut(deps: {
  callbackUrl: string
  revoke: () => Promise<boolean>
  signOut: (callbackUrl: string) => Promise<unknown>
  setSigningOut: (value: boolean) => void
  setFailed: (value: boolean) => void
}): Promise<'signed-out' | 'failed'> {
  deps.setFailed(false)
  deps.setSigningOut(true)
  const result = await signOutWithRevocation({
    revoke: deps.revoke,
    signOut: () => deps.signOut(deps.callbackUrl),
  })
  if (result === 'failed') {
    deps.setSigningOut(false)
    deps.setFailed(true)
  }
  return result
}

/** `POST /api/session/logout` (mismo origen: el navegador envía `Origin`). */
export async function requestSessionRevocation(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const response = await fetchImpl('/api/session/logout', { method: 'POST', credentials: 'same-origin' })
  return response.ok
}
