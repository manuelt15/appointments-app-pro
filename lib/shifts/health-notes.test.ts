import { describe, expect, it } from 'vitest'
import { shiftsForApiKey, withoutHealthData } from './health-notes'

describe('las notas de salud no salen por la clave de API', () => {
  it('quita notes del turno y deja el resto igual', () => {
    const shift = {
      _id: 's1',
      employeeId: 'e1',
      type: 'sick_leave',
      notes: 'diagnostico privado',
      startTime: '2026-09-13T09:00:00.000Z',
    }

    const clean = withoutHealthData(shift)

    expect(clean).not.toHaveProperty('notes')
    expect(clean).toMatchObject({ _id: 's1', employeeId: 'e1', type: 'sick_leave' })
    expect(JSON.stringify(clean)).not.toContain('diagnostico privado')
  })

  it('quita tambien las notas que quedaron en el historial de correcciones', () => {
    const shift = {
      _id: 's1',
      notes: 'parte medico',
      corrections: [{ at: '2026-01-01', by: 'u1', notes: 'diagnostico anterior' }],
    }

    const clean = withoutHealthData(shift)

    expect(clean).not.toHaveProperty('corrections')
    expect(JSON.stringify(clean)).not.toContain('parte medico')
    expect(JSON.stringify(clean)).not.toContain('diagnostico anterior')
  })

  it('no toca el turno original', () => {
    const shift = { _id: 's1', notes: 'diagnostico privado', corrections: [{ notes: 'x' }] }
    withoutHealthData(shift)
    expect(shift.notes).toBe('diagnostico privado')
    expect(shift.corrections).toHaveLength(1)
  })

  it('un turno sin notas se queda como estaba', () => {
    expect(withoutHealthData({ _id: 's2', type: 'shift' })).toEqual({ _id: 's2', type: 'shift' })
  })

  it('un listado vacio sigue vacio', () => {
    expect(shiftsForApiKey([])).toEqual([])
  })

  it('quita las notas de todas las filas del listado', () => {
    const rows = [{ _id: 's1', notes: 'a' }, { _id: 's2', notes: null }, { _id: 's3' }]
    const clean = shiftsForApiKey(rows)

    expect(clean).toEqual([{ _id: 's1' }, { _id: 's2' }, { _id: 's3' }])
    expect(rows[0]).toHaveProperty('notes')
  })
})
