'use client'

import { useState } from 'react'
import { signOut } from 'next-auth/react'
import { requestSessionRevocation, runSignOut } from '@/lib/auth/sign-out-client'

/**
 * Cierre de sesión viva con revocación confirmada, para cualquier botón de la
 * interfaz. Devuelve el estado que el botón necesita: `signingOut` (deshabilita)
 * y `failed` (muestra `nav.signOutFailed`). La lógica está en `runSignOut`.
 *
 * No es para el cierre posterior a borrar o marcar la cuenta: ahí la identidad
 * ya está invalidada y basta el `signOut` directo.
 */
export function useSessionSignOut() {
  const [signingOut, setSigningOut] = useState(false)
  const [failed, setFailed] = useState(false)

  const signOutConfirmed = ({ callbackUrl }: { callbackUrl: string }) =>
    runSignOut({
      callbackUrl,
      revoke: requestSessionRevocation,
      signOut: (url) => signOut({ callbackUrl: url }),
      setSigningOut,
      setFailed,
    })

  return { signOutConfirmed, signingOut, failed }
}
