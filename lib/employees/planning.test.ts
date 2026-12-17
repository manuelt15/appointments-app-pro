import { describe, expect, it } from 'vitest'
import { planningEmployee, planningEmployees } from './planning'

describe('planningEmployee', () => {
  it('deja solo los campos de planificacion y quita correo, telefono, cumpleanos y alta', () => {
    const row = {
      _id: '507f1f77bcf86cd799439011',
      fullName: 'Ana',
      color: '#6366f1',
      isActive: true,
      email: 'ana@example.com',
      phone: '600000000',
      birthday: '1990-05-04',
      startDate: '2024-01-15',
      businessId: 'b1',
    }

    expect(planningEmployee(row)).toStrictEqual({
      _id: '507f1f77bcf86cd799439011',
      fullName: 'Ana',
      color: '#6366f1',
      isActive: true,
    })
  })

  it('convierte una ficha de mongoose con toObject antes de recortar', () => {
    const doc = {
      toObject: () => ({
        _id: '507f1f77bcf86cd799439011',
        fullName: 'Ana',
        color: '#6366f1',
        isActive: true,
        email: 'ana@example.com',
      }),
    }

    expect(planningEmployee(doc)).toStrictEqual({
      _id: '507f1f77bcf86cd799439011',
      fullName: 'Ana',
      color: '#6366f1',
      isActive: true,
    })
  })

  it('no inventa claves ausentes con undefined', () => {
    const planned = planningEmployee({ _id: 'id1', fullName: 'Ana' })

    expect(Object.keys(planned).sort()).toEqual(['_id', 'fullName'])
  })

  it('planningEmployees proyecta todas las filas', () => {
    const planned = planningEmployees([
      { _id: 'a', fullName: 'Ana', color: '#111', isActive: true, email: 'ana@example.com' },
      { _id: 'b', fullName: 'Luis', color: '#222', isActive: false, phone: '600000000' },
    ])

    expect(planned).toStrictEqual([
      { _id: 'a', fullName: 'Ana', color: '#111', isActive: true },
      { _id: 'b', fullName: 'Luis', color: '#222', isActive: false },
    ])
  })
})
