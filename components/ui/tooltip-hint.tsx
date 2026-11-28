'use client'

import * as React from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/**
 * Tooltip para un botón de icono. Necesita un `TooltipProvider` por encima.
 *
 * La pista cuelga de un `span` en vez de colgar del botón porque un botón `disabled` no
 * emite eventos de puntero ni acepta foco: sin envoltorio, el tooltip no aparecería nunca
 * justo en el caso en que hace falta, que es explicar por qué está desactivado. El botón
 * sigue dentro, desactivado y con su `aria-label` como nombre accesible; el envoltorio solo
 * es alcanzable con Tab mientras el botón no lo es, para no añadir una parada de más.
 */
function TooltipHint({
  label,
  hint,
  disabled,
  children,
}: {
  label: string
  /** Segunda línea: por qué el botón no hace nada todavía. */
  hint?: string
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={disabled ? 0 : -1}
          className="inline-flex rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
        >
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">
        <span className="block">{label}</span>
        {hint && <span className="mt-1 block opacity-80">{hint}</span>}
      </TooltipContent>
    </Tooltip>
  )
}

export { TooltipHint }
