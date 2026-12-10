import { describe, expect, it, vi } from 'vitest'
import type { Collection, Document } from 'mongodb'
import { purgeExpiredRecords, snapshotClosedShifts } from './shift-records'

type Row = {
  _id: string
  businessId: string
  employeeId: string
  startTime: Date
  endTime: Date
  type?: string
  notes?: string
}

type Record_ = {
  shiftId: string
  businessId: string
  employeeId: string
  startTime: Date
  endTime: Date
  closedAt: Date
}

type Filter = { endTime?: { $lt?: Date }; shiftId?: { $in?: string[] } }

function matches(row: Record_, filter: Filter) {
  if (filter.endTime?.$lt && !(row.endTime.getTime() < filter.endTime.$lt.getTime())) return false
  if (filter.shiftId?.$in && !filter.shiftId.$in.includes(row.shiftId)) return false
  return true
}

/** Coleccion en memoria con la misma forma que usa la purga real. */
function fakeRecords() {
  const rows: Record_[] = []
  const deleteMany = vi.fn(async (filter: Filter) => {
    let deletedCount = 0
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (matches(rows[index], filter)) {
        rows.splice(index, 1)
        deletedCount += 1
      }
    }
    return { deletedCount }
  })
  return {
    rows,
    deleteMany,
    bulkWrite: async (operations: Array<{ updateOne: { filter: { shiftId: string }; update: { $setOnInsert: Record_ } } }>) => {
      let upsertedCount = 0
      for (const operation of operations) {
        const { filter, update } = operation.updateOne
        // $setOnInsert: si el registro ya existe no se toca, aunque el turno haya cambiado.
        if (!rows.some((row) => row.shiftId === filter.shiftId)) {
          rows.push({ ...update.$setOnInsert })
          upsertedCount += 1
        }
      }
      return { upsertedCount }
    },
    find: (filter: Filter) => {
      const cursor = {
        sort: () => cursor,
        toArray: async () => rows.filter((row) => matches(row, filter)).map((row) => ({ ...row })),
      }
      return cursor
    },
  }
}

function fakeShifts(rows: Row[]) {
  let filter: { endTime: { $lt: Date } }
  return {
    find: (next: typeof filter) => {
      filter = next
      return {
        // Aplica el mismo filtro que Mongo: solo los turnos ya cerrados.
        toArray: async () =>
          rows
            .filter((row) => row.endTime.getTime() < filter.endTime.$lt.getTime())
            .map((row) => ({ ...row })),
      }
    },
  }
}

const asCollection = (value: object) => value as unknown as Collection<Document>

const closedShift = (overrides: Partial<Row> = {}): Row => ({
  _id: '507f1f77bcf86cd799439091',
  businessId: 'b1',
  employeeId: '507f1f77bcf86cd799439011',
  startTime: new Date('2023-01-10T09:00:00.000Z'),
  endTime: new Date('2023-01-10T17:00:00.000Z'),
  type: 'sick_leave',
  notes: 'parte medico',
  ...overrides,
})

describe('registro cerrado e inmutable', () => {
  it('solo guarda la copia de los turnos que ya terminaron', async () => {
    const now = new Date('2026-12-10T00:00:00.000Z')
    const future = closedShift({
      _id: '507f1f77bcf86cd799439092',
      startTime: new Date('2026-12-11T09:00:00.000Z'),
      endTime: new Date('2026-12-11T17:00:00.000Z'),
    })
    const records = fakeRecords()

    const created = await snapshotClosedShifts(
      asCollection(fakeShifts([closedShift(), future])),
      asCollection(records),
      now,
    )

    expect(created).toBe(1)
    expect(records.rows).toHaveLength(1)
    expect(records.rows[0]).toMatchObject({
      shiftId: '507f1f77bcf86cd799439091',
      businessId: 'b1',
      employeeId: '507f1f77bcf86cd799439011',
      startTime: new Date('2023-01-10T09:00:00.000Z'),
      endTime: new Date('2023-01-10T17:00:00.000Z'),
      closedAt: now,
    })
  })

  it('no guarda notas ni la categoria medica en el registro de cuatro anos', async () => {
    const records = fakeRecords()

    await snapshotClosedShifts(asCollection(fakeShifts([closedShift()])), asCollection(records))

    expect(records.rows[0]).not.toHaveProperty('notes')
    expect(records.rows[0]).not.toHaveProperty('type')
  })

  it('el cierre no se reescribe aunque el turno cambie despues', async () => {
    const now = new Date('2026-12-10T00:00:00.000Z')
    const shift = closedShift()
    const records = fakeRecords()
    const shifts = fakeShifts([shift])

    await snapshotClosedShifts(asCollection(shifts), asCollection(records), now)
    // Alguien mueve el turno (una escritura antigua o directa a la base).
    shift.endTime = new Date('2027-01-10T17:00:00.000Z')
    const created = await snapshotClosedShifts(asCollection(shifts), asCollection(records), now)

    expect(created).toBe(0)
    expect(records.rows[0].endTime).toEqual(new Date('2023-01-10T17:00:00.000Z'))
  })
})

describe('purga por el registro cerrado', () => {
  it('borra los registros vencidos y devuelve lo que purga', async () => {
    const now = new Date('2026-12-10T00:00:00.000Z')
    const records = fakeRecords()
    const shifts = fakeShifts([
      closedShift({
        startTime: new Date('2021-01-10T09:00:00.000Z'),
        endTime: new Date('2021-01-10T17:00:00.000Z'),
      }),
      closedShift({ _id: '507f1f77bcf86cd799439093', endTime: new Date('2026-12-09T17:00:00.000Z') }),
    ])
    await snapshotClosedShifts(asCollection(shifts), asCollection(records), now)

    const purged = await purgeExpiredRecords(asCollection(records), new Date('2022-12-10T00:00:00.000Z'))

    expect(purged).toEqual([
      {
        shiftId: '507f1f77bcf86cd799439091',
        employeeId: '507f1f77bcf86cd799439011',
        endTime: new Date('2021-01-10T17:00:00.000Z'),
      },
    ])
    expect(records.rows).toHaveLength(1)
    expect(records.deleteMany).toHaveBeenCalledTimes(1)
  })

  it('conserva lo que sigue dentro del plazo sin escribir nada', async () => {
    const records = fakeRecords()
    await snapshotClosedShifts(
      asCollection(fakeShifts([closedShift({ endTime: new Date('2026-12-09T17:00:00.000Z') })])),
      asCollection(records),
      new Date('2026-12-10T00:00:00.000Z'),
    )

    const purged = await purgeExpiredRecords(asCollection(records), new Date('2022-12-10T00:00:00.000Z'))

    expect(purged).toEqual([])
    expect(records.deleteMany).not.toHaveBeenCalled()
    expect(records.rows).toHaveLength(1)
  })
})
