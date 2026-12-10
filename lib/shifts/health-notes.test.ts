import { describe, expect, it } from 'vitest'
import { DELEGATED_TYPE_FOR_HEALTH_LEAVE, planningShift, planningShifts } from './health-notes'

describe('la proyeccion de planificacion de la clave de API', () => {
  it('quita las notas y deja el resto del turno', () => {
    const shift = {
      _id: 's1',
      employeeId: 'e1',
      type: 'shift',
      notes: 'cambio con Marta',
      startTime: '2026-09-13T09:00:00.000Z',
    }

    const clean = planningShift(shift)

    expect(clean).not.toHaveProperty('notes')
    expect(clean).toMatchObject({ _id: 's1', employeeId: 'e1', type: 'shift' })
    expect(JSON.stringify(clean)).not.toContain('cambio con Marta')
  })

  it('quita el historial de correcciones, que guarda las notas anteriores', () => {
    const shift = {
      _id: 's1',
      notes: 'parte medico',
      corrections: [{ at: '2026-01-01', by: 'u1', notes: 'diagnostico anterior' }],
    }

    const clean = planningShift(shift)

    expect(clean).not.toHaveProperty('corrections')
    expect(JSON.stringify(clean)).not.toContain('parte medico')
    expect(JSON.stringify(clean)).not.toContain('diagnostico anterior')
  })

  it('sustituye la categoria medica por una etiqueta que no se puede reescribir', () => {
    const clean = planningShift({ _id: 's1', type: 'sick_leave' })

    expect(clean.type).toBe(DELEGATED_TYPE_FOR_HEALTH_LEAVE)
    // La etiqueta no es un tipo del esquema: CreateShiftSchema/UpdateShiftSchema la rechazan.
    expect(DELEGATED_TYPE_FOR_HEALTH_LEAVE).not.toBe('sick_leave')
    expect(DELEGATED_TYPE_FOR_HEALTH_LEAVE).not.toBe('time_off')
  })

  it('no deja distinguir una baja de unas vacaciones ni de un permiso', () => {
    // Si solo se renombrara `sick_leave`, el mapeo seria uno a uno y la clave
    // sabria igualmente quien esta de baja. Vacaciones, baja y permiso salen
    // iguales: se ve que la persona no trabaja, no el motivo.
    const leave = planningShift({ _id: 's1', type: 'sick_leave' })
    const vacation = planningShift({ _id: 's2', type: 'vacation' })
    const timeOff = planningShift({ _id: 's3', type: 'time_off' })

    expect(leave.type).toBe(DELEGATED_TYPE_FOR_HEALTH_LEAVE)
    expect(vacation.type).toBe(DELEGATED_TYPE_FOR_HEALTH_LEAVE)
    expect(timeOff.type).toBe(DELEGATED_TYPE_FOR_HEALTH_LEAVE)
  })

  it('deja intacto un turno de trabajo', () => {
    const working = planningShift({ _id: 's4', type: 'shift' })

    expect(working.type).toBe('shift')
  })

  it('no toca el turno original', () => {
    const shift = { _id: 's1', type: 'sick_leave', notes: 'diagnostico privado', corrections: [{ notes: 'x' }] }
    planningShift(shift)
    expect(shift.type).toBe('sick_leave')
    expect(shift.notes).toBe('diagnostico privado')
    expect(shift.corrections).toHaveLength(1)
  })

  it('abre un documento de Mongoose antes de copiarlo', () => {
    // Un documento de Mongoose lleva campos internos propios ($__) que no
    // pueden acabar en el JSON: se copia lo que devuelve toObject().
    const document = {
      $__: { internal: true },
      _id: 's1',
      type: 'sick_leave',
      notes: 'parte medico',
      toObject: () => ({ _id: 's1', type: 'sick_leave', notes: 'parte medico' }),
    }

    const clean = planningShift(document)

    expect(clean).toEqual({ _id: 's1', type: DELEGATED_TYPE_FOR_HEALTH_LEAVE })
  })

  it('un turno sin nada que ocultar se queda como estaba', () => {
    expect(planningShift({ _id: 's2', type: 'shift' })).toEqual({ _id: 's2', type: 'shift' })
  })

  it('un listado vacio sigue vacio', () => {
    expect(planningShifts([])).toEqual([])
  })

  it('proyecta todas las filas del listado', () => {
    const rows = [
      { _id: 's1', type: 'sick_leave', notes: 'a' },
      { _id: 's2', type: 'shift', notes: null },
      { _id: 's3', type: 'vacation' },
    ]
    const clean = planningShifts(rows)

    expect(clean).toEqual([
      { _id: 's1', type: DELEGATED_TYPE_FOR_HEALTH_LEAVE },
      { _id: 's2', type: 'shift' },
      { _id: 's3', type: DELEGATED_TYPE_FOR_HEALTH_LEAVE },
    ])
    expect(rows[0]).toHaveProperty('notes')
  })
})
