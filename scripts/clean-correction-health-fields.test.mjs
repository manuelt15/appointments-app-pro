import { describe, expect, it } from 'vitest'
import { cleanCorrectionHealthFields, runCleanup } from './clean-correction-health-fields.mjs'

/** Doble de la colección `shifts` que aplica el mismo filtro y los `$unset` del script. */
function fakeDb(rows) {
  const shifts = {
    rows,
    updateManyCalls: 0,
    async countDocuments(filter) {
      if (!filter) return rows.length
      return rows.filter((row) => matchesHealth(row, filter)).length
    },
    async updateMany(filter, update, options) {
      shifts.updateManyCalls += 1
      let modifiedCount = 0
      const filters = options?.arrayFilters ?? []
      const conditions = Object.fromEntries(
        filters.flatMap((entry) => Object.entries(entry)),
      )
      for (const row of rows) {
        if (!matchesHealth(row, filter)) continue
        let changed = false
        for (const path of Object.keys(update.$unset ?? {})) {
          const match = /^corrections\.\$\[(\w+)\]\.(\w+)$/.exec(path)
          if (!match) continue
          const [, identifier, field] = match
          const condition = conditions[`${identifier}.${field}`]
          if (!condition?.$exists) continue
          for (const correction of row.corrections ?? []) {
            if (Object.prototype.hasOwnProperty.call(correction, field)) {
              delete correction[field]
              changed = true
            }
          }
        }
        if (changed) modifiedCount += 1
      }
      return { modifiedCount }
    },
  }
  return {
    databaseName: 'appointments-test',
    shifts,
    collection: (name) => {
      if (name === 'shifts') return shifts
      throw new Error(`coleccion inesperada: ${name}`)
    },
  }
}

function matchesHealth(row, filter) {
  const elemMatch = filter?.corrections?.$elemMatch
  if (!elemMatch) return true
  return (row.corrections ?? []).some((correction) =>
    elemMatch.$or.some((clause) =>
      Object.entries(clause).some(([field, condition]) =>
        condition?.$exists ? Object.prototype.hasOwnProperty.call(correction, field) : false,
      ),
    ),
  )
}

const sampleRows = () => [
  {
    _id: 'a',
    corrections: [
      {
        at: new Date('2026-01-01T08:00:00.000Z'),
        by: 'u1',
        employeeId: 'e1',
        startTime: new Date('2026-01-01T09:00:00.000Z'),
        endTime: new Date('2026-01-01T17:00:00.000Z'),
        notes: 'parte medico: lumbalgia',
      },
    ],
  },
  {
    _id: 'b',
    corrections: [
      {
        at: new Date('2026-01-02T08:00:00.000Z'),
        by: 'u2',
        employeeId: 'e2',
        startTime: new Date('2026-01-02T09:00:00.000Z'),
        endTime: new Date('2026-01-02T17:00:00.000Z'),
        type: 'sick_leave',
      },
    ],
  },
  {
    _id: 'c',
    corrections: [
      {
        at: new Date('2026-01-03T08:00:00.000Z'),
        by: 'u3',
        employeeId: 'e3',
        startTime: new Date('2026-01-03T09:00:00.000Z'),
        endTime: new Date('2026-01-03T17:00:00.000Z'),
        reason: 'entro a las 10',
      },
    ],
  },
  {
    _id: 'd',
    corrections: [
      {
        at: new Date('2026-01-04T08:00:00.000Z'),
        by: 'u4',
        employeeId: 'e4',
        startTime: new Date('2026-01-04T09:00:00.000Z'),
        endTime: new Date('2026-01-04T17:00:00.000Z'),
        type: 'sick_leave',
        notes: 'otra nota',
      },
    ],
  },
]

describe('scripts/clean-correction-health-fields', () => {
  it('en simulación cuenta los turnos afectados y no escribe nada', async () => {
    const db = fakeDb(sampleRows())
    const logs = []

    const result = await cleanCorrectionHealthFields(db, { log: (line) => logs.push(line) })

    expect(result).toMatchObject({ total: 4, affected: 3, updated: 0, left: 3 })
    expect(db.shifts.updateManyCalls).toBe(0)
    expect(db.shifts.rows[0].corrections[0].notes).toBe('parte medico: lumbalgia')
    expect(logs.join('\n')).toContain('Modo simulación')
  })

  it('con --aplicar quita solo notes y type y deja intacto el resto de la corrección', async () => {
    const db = fakeDb(sampleRows())

    const result = await cleanCorrectionHealthFields(db, { apply: true, log: () => {} })

    expect(result).toMatchObject({ affected: 3, updated: 3, left: 0 })
    const [a, b, c, d] = db.shifts.rows
    expect(a.corrections[0]).toEqual({
      at: new Date('2026-01-01T08:00:00.000Z'),
      by: 'u1',
      employeeId: 'e1',
      startTime: new Date('2026-01-01T09:00:00.000Z'),
      endTime: new Date('2026-01-01T17:00:00.000Z'),
    })
    expect(b.corrections[0]).not.toHaveProperty('type')
    expect(b.corrections[0]).toMatchObject({ employeeId: 'e2', by: 'u2' })
    expect(c.corrections[0]).toMatchObject({ reason: 'entro a las 10' })
    expect(d.corrections[0]).not.toHaveProperty('notes')
    expect(d.corrections[0]).not.toHaveProperty('type')
    expect(d.corrections[0]).toMatchObject({ employeeId: 'e4', by: 'u4' })
  })

  it('es idempotente: la segunda pasada no actualiza nada', async () => {
    const db = fakeDb(sampleRows())

    await cleanCorrectionHealthFields(db, { apply: true, log: () => {} })
    const second = await cleanCorrectionHealthFields(db, { apply: true, log: () => {} })

    expect(second).toMatchObject({ affected: 0, updated: 0, left: 0 })
    expect(db.shifts.updateManyCalls).toBe(1)
  })

  it('con --aplicar devuelve código de error si quedan filas tras escribir', async () => {
    const db = fakeDb(sampleRows())
    // La escritura no quita nada: quedan las 3 filas afectadas.
    db.shifts.updateMany = async () => ({ modifiedCount: 0 })
    const errors = []

    const code = await runCleanup({
      db,
      apply: true,
      log: () => {},
      error: (line) => errors.push(line),
    })

    expect(code).toBe(1)
    expect(errors.join('\n')).toContain('quedan 3 turnos')
  })

  it('en simulación no falla aunque queden filas, y con --aplicar limpio devuelve 0', async () => {
    const simulated = await runCleanup({ db: fakeDb(sampleRows()), apply: false, log: () => {} })
    const applied = await runCleanup({
      db: fakeDb(sampleRows()),
      apply: true,
      log: () => {},
      error: () => {
        throw new Error('no debería escribir error')
      },
    })

    expect(simulated).toBe(0)
    expect(applied).toBe(0)
  })
})
