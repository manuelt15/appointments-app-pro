import { describe, expect, it } from 'vitest'
import { Shift } from './Shift'

const now = new Date('2026-01-10T09:00:00.000Z')

describe('Shift.corrections', () => {
  it('una correccion sin type ni notes pasa la validacion del esquema', async () => {
    const shift = new Shift({
      businessId: 'b1',
      employeeId: 'e1',
      startTime: now,
      endTime: new Date(now.getTime() + 8 * 60 * 60 * 1000),
      corrections: [
        {
          at: new Date(),
          by: 'u1',
          employeeId: 'e1',
          startTime: now,
          endTime: new Date(now.getTime() + 8 * 60 * 60 * 1000),
        },
      ],
    })

    await expect(shift.validate()).resolves.toBeUndefined()
  })

  it('el esquema de correcciones no declara los campos de salud type ni notes', () => {
    const corrections = Shift.schema.path('corrections')
    const correctionSchema = (corrections as unknown as { schema: typeof Shift.schema }).schema

    expect(correctionSchema.path('type')).toBeUndefined()
    expect(correctionSchema.path('notes')).toBeUndefined()
  })
})
