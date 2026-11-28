import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { t } from '@/lib/i18n/translate'

const source = readFileSync('components/calendar/ShiftCalendar.tsx', 'utf8')

/**
 * Los dos botones de icono de la cabecera del calendario llevan tooltip: el de correo
 * porque de momento no envía nada y hay que decir por qué, y el del PDF porque el icono
 * solo no explica qué descarga. El nombre accesible sigue en el aria-label del botón.
 */
describe('botones de acción del calendario (tooltips)', () => {
  it.each([
    { labelKey: 'calendar.emailSchedule', hintKey: 'calendar.emailNeedsProvider' },
    { labelKey: 'calendar.downloadPdf', hintKey: null },
  ])('el tooltip de $labelKey se enlaza con su botón', ({ labelKey, hintKey }) => {
    const wrapper = source.split('<TooltipHint').find((part) => part.split('</TooltipHint>')[0].includes(labelKey))
    expect(wrapper, `${labelKey}: el botón tiene que ir dentro de TooltipHint`).toBeDefined()

    const opening = wrapper!.split('>')[0]
    expect(opening).toContain(`label={t('${labelKey}')}`)
    if (hintKey) expect(opening).toContain(`hint={t('${hintKey}')}`)

    const body = wrapper!.split('</TooltipHint>')[0]
    expect(body, 'el nombre accesible se queda en el aria-label del botón').toContain(`aria-label={t('${labelKey}')}`)
  })

  it('no deja ningún title nativo que saque un segundo tooltip encima', () => {
    expect(source).not.toMatch(/\stitle=/)
  })

  it('monta el proveedor de tooltips que Radix necesita', () => {
    expect(source).toContain('<TooltipProvider>')
  })

  it.each(['es', 'en'] as const)('el aviso de proveedor está escrito en %s', (locale) => {
    const text = t(locale, 'calendar.emailNeedsProvider')
    expect(text).not.toBe('calendar.emailNeedsProvider')
    expect(text.length).toBeGreaterThan(10)
  })
})
