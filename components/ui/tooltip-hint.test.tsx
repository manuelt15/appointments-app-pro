import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TooltipProvider } from './tooltip'
import { TooltipHint } from './tooltip-hint'

/**
 * Un botón `disabled` no emite eventos de puntero y no recibe foco, así que el tooltip
 * que explica por qué está desactivado no llegaría a verse nunca. La guarda comprueba
 * que la pista cuelga de un envoltorio que sí recibe el ratón y el teclado, y que el
 * botón de dentro sigue desactivado y con su nombre accesible intacto.
 */
function render(disabled: boolean) {
  return renderToStaticMarkup(
    <TooltipProvider>
      <TooltipHint label="Enviar por correo el horario de esta semana a cada empleado" hint="Todavía no hay proveedor de correo." disabled={disabled}>
        <button type="button" disabled={disabled} aria-label="Enviar por correo el horario de esta semana a cada empleado">
          correo
        </button>
      </TooltipHint>
    </TooltipProvider>
  )
}

describe('tooltip sobre un botón de icono desactivado', () => {
  it('cuelga la pista de un envoltorio que recibe el ratón y el foco', () => {
    const markup = render(true)
    const trigger = markup.match(/<span[^>]*data-slot="tooltip-trigger"[^>]*>/)?.[0] ?? ''

    expect(trigger, 'el tooltip necesita un disparador propio').not.toBe('')
    expect(trigger, 'el envoltorio tiene que ser alcanzable con Tab').toContain('tabindex="0"')
    expect(markup, 'el botón no puede dejar de ser un botón').toContain('<button')
    expect(markup, 'el botón sigue desactivado: el tooltip no lo habilita').toContain('disabled=""')
    expect(markup, 'el nombre accesible sigue saliendo del aria-label del botón').toContain('aria-label="Enviar por correo el horario')
    expect(markup, 'el title nativo daría un segundo tooltip encima').not.toContain('title="')
  })

  it('no añade una parada de tabulación de más cuando el botón sí se puede pulsar', () => {
    const markup = render(false)
    const trigger = markup.match(/<span[^>]*data-slot="tooltip-trigger"[^>]*>/)?.[0] ?? ''

    expect(trigger).toContain('tabindex="-1"')
    expect(markup).not.toContain('disabled=""')
  })
})
