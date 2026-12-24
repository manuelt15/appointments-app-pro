import { readFileSync } from 'node:fs'
import { ObjectId } from 'mongodb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const shiftsFind = vi.fn()
const shiftsDeleteMany = vi.fn()
const shiftsCount = vi.fn()
const recordsFind = vi.fn()
const recordsBulkWrite = vi.fn()
const recordsDeleteMany = vi.fn()
const recordsCount = vi.fn()
const employeesFind = vi.fn()
const employeesDeleteOne = vi.fn()
const recordsDistinct = vi.fn()
const businessesFind = vi.fn()
const finishPendingDeletions = vi.fn()
const reconcileOrphanEmployees = vi.fn()

vi.mock('@/lib/account/deletion', () => ({ finishPendingDeletions, reconcileOrphanEmployees }))

vi.mock('@/lib/mongodb/client', () => ({
  connectDB: async () => {},
  clientPromise: Promise.resolve({
    db: () => ({
      collection: (name: string) => {
        if (name === 'shifts') {
          return { find: shiftsFind, deleteMany: shiftsDeleteMany, countDocuments: shiftsCount }
        }
        if (name === 'shiftrecords') {
          return {
            find: recordsFind,
            bulkWrite: recordsBulkWrite,
            deleteMany: recordsDeleteMany,
            countDocuments: recordsCount,
            distinct: recordsDistinct,
          }
        }
        if (name === 'businesses') return { find: businessesFind }
        return { find: employeesFind, deleteOne: employeesDeleteOne }
      },
    }),
  }),
}))

const { GET } = await import('./route')

const cursor = (rows: unknown[]) => {
  const value = { sort: () => value, toArray: async () => rows }
  return value
}

const request = (authorization?: string) =>
  new NextRequest('http://localhost/api/cron/retention', {
    headers: authorization ? { authorization } : {},
  })

const employee = (id: string) => ({ _id: { toString: () => id }, businessId: 'b1' })

// Doble de una colección que APLICA el filtro (igualdad, `$regex`, `$gte` y
// `$ne: null` y `$in`). Si la consulta olvida el negocio, la identidad o la fecha,
// el resultado cambia y el caso se pone rojo.
type Row = Record<string, unknown>
const matches = (row: Row, filter: Record<string, unknown>) =>
  Object.entries(filter).every(([field, expected]) => {
    const actual = row[field]
    if (typeof expected !== 'object' || expected === null || !Object.keys(expected).some((k) => k.startsWith('$'))) {
      return actual === expected
    }
    const { $regex, $options, $gte, $ne, $in, ...unknown } = expected as {
      $regex?: string
      $options?: string
      $gte?: Date
      $ne?: null
      $in?: unknown[]
    }
    if (Object.keys(unknown).length > 0) throw new Error(`Operador sin simular: ${Object.keys(unknown)}`)
    // Como en Mongo: `$in` con `null` casa también con el campo ausente.
    if ($in !== undefined && !$in.includes(actual ?? null)) return false
    if ($regex !== undefined && !(typeof actual === 'string' && new RegExp($regex, $options).test(actual))) return false
    if ($gte !== undefined && !((actual as Date) >= $gte)) return false
    if ($ne !== undefined && (actual ?? null) === $ne) return false
    return true
  })
const countIn = (rows: Row[]) => async (filter: Record<string, unknown> = {}) =>
  rows.filter((row) => matches(row, filter)).length

const closedShift = () => ({
  _id: '507f1f77bcf86cd799439091',
  businessId: 'b1',
  employeeId: '507f1f77bcf86cd799439011',
  startTime: new Date('2023-01-10T09:00:00.000Z'),
  endTime: new Date('2023-01-10T17:00:00.000Z'),
  type: 'sick_leave',
  notes: 'parte medico',
})

const expiredRecord = (shiftId: string, endTime: string) => ({
  shiftId,
  businessId: 'b1',
  employeeId: '507f1f77bcf86cd799439011',
  startTime: new Date('2023-01-10T09:00:00.000Z'),
  endTime: new Date(endTime),
})

describe('GET /api/cron/retention', () => {
  beforeEach(() => {
    shiftsFind.mockReset()
    shiftsDeleteMany.mockReset()
    shiftsCount.mockReset()
    recordsFind.mockReset()
    recordsBulkWrite.mockReset()
    recordsDeleteMany.mockReset()
    recordsCount.mockReset()
    employeesFind.mockReset()
    employeesDeleteOne.mockReset()
    recordsDistinct.mockReset()
    businessesFind.mockReset()
    finishPendingDeletions.mockReset()
    reconcileOrphanEmployees.mockReset()

    shiftsFind.mockReturnValue(cursor([]))
    shiftsDeleteMany.mockResolvedValue({ deletedCount: 0 })
    shiftsCount.mockResolvedValue(0)
    recordsFind.mockReturnValue(cursor([]))
    recordsBulkWrite.mockResolvedValue({ upsertedCount: 0 })
    recordsDeleteMany.mockResolvedValue({ deletedCount: 0 })
    recordsCount.mockResolvedValue(0)
    employeesFind.mockReturnValue(cursor([]))
    employeesDeleteOne.mockResolvedValue({ deletedCount: 1 })
    recordsDistinct.mockResolvedValue([])
    businessesFind.mockReturnValue(cursor([]))
    finishPendingDeletions.mockResolvedValue({ completed: [], pending: [] })
    reconcileOrphanEmployees.mockResolvedValue({
      mode: 'simulacion',
      wouldDelete: 0,
      wouldDeleteByClass: { negocioInexistente: 0, sinPuntero: 0 },
      review: { atypical: 0, missingDate: 0 },
    })
    vi.stubEnv('CRON_SECRET', 'secreto-de-prueba')
  })

  it('no deja borrar nada sin el secreto de Vercel Cron', async () => {
    const response = await GET(request())

    expect(response.status).toBe(401)
    expect(recordsDeleteMany).not.toHaveBeenCalled()
    expect(shiftsDeleteMany).not.toHaveBeenCalled()
  })

  it('no hace nada si el secreto no esta configurado, en vez de quedar abierta', async () => {
    vi.stubEnv('CRON_SECRET', '')

    const response = await GET(request('Bearer '))

    expect(response.status).toBe(500)
    expect(recordsDeleteMany).not.toHaveBeenCalled()
  })

  it('cierra en un registro inmutable cada turno terminado, sin notas ni categoria medica', async () => {
    shiftsFind.mockReturnValue(cursor([closedShift()]))
    recordsBulkWrite.mockResolvedValue({ upsertedCount: 1 })

    const response = await GET(request('Bearer secreto-de-prueba'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data.closedRecords.created).toBe(1)
    const [operations] = recordsBulkWrite.mock.calls[0] as [
      Array<{ updateOne: { filter: { shiftId: string }; update: { $setOnInsert: Record<string, unknown> } } }>,
    ]
    expect(operations[0].updateOne.filter).toEqual({ shiftId: '507f1f77bcf86cd799439091' })
    // Solo se escribe si el registro no existe: el cierre no se reescribe.
    expect(operations[0].updateOne.update.$setOnInsert).toMatchObject({
      shiftId: '507f1f77bcf86cd799439091',
      businessId: 'b1',
      employeeId: '507f1f77bcf86cd799439011',
      startTime: new Date('2023-01-10T09:00:00.000Z'),
      endTime: new Date('2023-01-10T17:00:00.000Z'),
    })
    expect(operations[0].updateOne.update.$setOnInsert).not.toHaveProperty('notes')
    expect(operations[0].updateOne.update.$setOnInsert).not.toHaveProperty('type')
    expect(shiftsDeleteMany).not.toHaveBeenCalled()
  })

  it('purga por el registro cerrado y deja prueba de lo que borra y de lo que conserva', async () => {
    recordsFind.mockReturnValue(
      cursor([
        expiredRecord('507f1f77bcf86cd799439091', '2021-01-10T17:00:00.000Z'),
        expiredRecord('507f1f77bcf86cd799439092', '2022-02-10T17:00:00.000Z'),
      ]),
    )
    recordsDeleteMany.mockResolvedValue({ deletedCount: 2 })
    recordsCount.mockResolvedValue(4)
    shiftsDeleteMany.mockResolvedValue({ deletedCount: 2 })

    const response = await GET(request('Bearer secreto-de-prueba'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(recordsDeleteMany).toHaveBeenCalledTimes(1)
    const [recordFilter] = recordsDeleteMany.mock.calls[0] as [{ shiftId: { $in: string[] } }]
    expect(recordFilter.shiftId.$in).toEqual([
      '507f1f77bcf86cd799439091',
      '507f1f77bcf86cd799439092',
    ])
    // El turno se va con su registro, no por una fecha del propio turno.
    const [shiftFilter] = shiftsDeleteMany.mock.calls[0] as [{ _id: { $in: Array<{ toString(): string }> } }]
    expect(shiftFilter._id.$in.map((id) => id.toString())).toEqual([
      '507f1f77bcf86cd799439091',
      '507f1f77bcf86cd799439092',
    ])
    expect(body.data).toMatchObject({ years: 4, deletedShifts: 2 })
    expect(body.data.closedRecords).toMatchObject({ created: 0, purged: 2, kept: 4 })
    expect(body.data.closedRecords.purgedSample).toEqual([
      {
        shiftId: '507f1f77bcf86cd799439091',
        employeeId: '507f1f77bcf86cd799439011',
        endTime: '2021-01-10T17:00:00.000Z',
      },
      {
        shiftId: '507f1f77bcf86cd799439092',
        employeeId: '507f1f77bcf86cd799439011',
        endTime: '2022-02-10T17:00:00.000Z',
      },
    ])
  })

  it('no borra ningun turno mientras su registro siga dentro del plazo', async () => {
    recordsFind.mockReturnValue(cursor([]))
    recordsCount.mockResolvedValue(7)

    const response = await GET(request('Bearer secreto-de-prueba'))
    const body = await response.json()

    expect(recordsDeleteMany).not.toHaveBeenCalled()
    expect(shiftsDeleteMany).not.toHaveBeenCalled()
    expect(body.data.closedRecords).toMatchObject({ purged: 0, kept: 7 })
  })

  it('borra las fichas anonimizadas que ya no tienen turnos', async () => {
    employeesFind.mockReturnValue(
      cursor([employee('aaaabbbbccccddddeeeeffff'), employee('111122223333444455556666')]),
    )
    shiftsCount.mockResolvedValueOnce(0).mockResolvedValueOnce(2)
    const response = await GET(request('Bearer secreto-de-prueba'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data).toMatchObject({ deletedEmployees: 1 })
    expect(employeesDeleteOne).toHaveBeenCalledTimes(1)
  })

  it('respeta la ficha que aun conserva turnos dentro del plazo', async () => {
    employeesFind.mockReturnValue(cursor([employee('111122223333444455556666')]))
    shiftsCount.mockResolvedValue(1)

    await GET(request('Bearer secreto-de-prueba'))

    expect(employeesDeleteOne).not.toHaveBeenCalled()
  })

  describe('ficha anonimizada con copias cerradas vigentes', () => {
    // appointments-app-pro-2026-12-24-002, parte A: el turno vivo se puede
    // reasignar o borrar; la copia cerrada sigue siendo de quien la trabajó.
    const ID = 'aaaabbbbccccddddeeeeffff'
    const NOW = new Date('2026-12-24T03:00:00.000Z')
    const CUTOFF = new Date('2022-12-24T03:00:00.000Z')
    const WITHIN = new Date('2023-06-01T17:00:00.000Z')
    const EXPIRED = new Date(CUTOFF.getTime() - 1)

    let shiftRows: Row[]
    let recordRows: Row[]
    let employeeRows: Row[]

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
      shiftRows = []
      recordRows = []
      employeeRows = [{ _id: { toString: () => ID }, businessId: 'b1', anonymizedAt: NOW }]
      employeesFind.mockImplementation(() => cursor([...employeeRows]))
      shiftsCount.mockImplementation((filter) => countIn(shiftRows)(filter))
      recordsCount.mockImplementation((filter) => countIn(recordRows)(filter))
      employeesDeleteOne.mockImplementation(async (filter) => {
        const index = employeeRows.findIndex((row) => matches(row, filter))
        if (index < 0) return { deletedCount: 0 }
        employeeRows.splice(index, 1)
        return { deletedCount: 1 }
      })
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    const run = async () => (await (await GET(request('Bearer secreto-de-prueba'))).json()).data.deletedEmployees

    it.each<[string, () => void]>([
      ['un turno vivo propio', () => shiftRows.push({ businessId: 'b1', employeeId: ID })],
      ['un turno vivo con el id antiguo en mayúsculas', () => shiftRows.push({ businessId: 'b1', employeeId: ID.toUpperCase() })],
      ['una copia vigente aunque el turno vivo ya sea de otro', () => {
        shiftRows.push({ businessId: 'b1', employeeId: '111122223333444455556666' })
        recordRows.push({ businessId: 'b1', employeeId: ID, endTime: WITHIN })
      }],
      ['una copia vigente con el id antiguo en mayúsculas', () => recordRows.push({ businessId: 'b1', employeeId: ID.toUpperCase(), endTime: WITHIN })],
      ['una copia que acaba justo en el corte', () => recordRows.push({ businessId: 'b1', employeeId: ID, endTime: CUTOFF })],
    ])('no la borra si queda %s', async (_caso, seed) => {
      seed()

      expect(await run()).toBe(0)
      expect(employeeRows).toHaveLength(1)
    })

    it('la borra cuando vence la última copia, aunque otro negocio tenga referencias al mismo id', async () => {
      recordRows.push(
        { businessId: 'b1', employeeId: ID, endTime: EXPIRED },
        { businessId: 'b2', employeeId: ID, endTime: WITHIN },
      )
      shiftRows.push({ businessId: 'b2', employeeId: ID })

      expect(await run()).toBe(1)
      expect(employeeRows).toEqual([])
    })

    it('solo cuenta lo que de verdad se ha borrado', async () => {
      employeesDeleteOne.mockResolvedValue({ deletedCount: 0 })

      expect(await run()).toBe(0)
    })

    it('no borra la ficha que ha dejado de estar anonimizada entre la lectura y el borrado', async () => {
      const row = employeeRows[0]
      shiftsCount.mockImplementation(async () => {
        row.anonymizedAt = null
        return 0
      })

      expect(await run()).toBe(0)
      expect(employeeRows).toHaveLength(1)
    })

    const POINTERS: Array<[string, Row]> = [
      ['ausente', {}],
      ['null', { businessId: null }],
      ['vacío', { businessId: '' }],
    ]
    const withPointer = (pointer: Row) => {
      delete employeeRows[0].businessId
      Object.assign(employeeRows[0], pointer)
    }

    describe.each(POINTERS)('ficha sin negocio (puntero %s)', (_nombre, pointer) => {
      beforeEach(() => withPointer(pointer))

      it('sin referencias se borra', async () => {
        expect(await run()).toBe(1)
        expect(employeeRows).toEqual([])
      })

      it('una copia vencida por sí sola no la retiene', async () => {
        recordRows.push({ businessId: 'b1', employeeId: ID, endTime: EXPIRED })

        expect(await run()).toBe(1)
        expect(employeeRows).toEqual([])
      })

      it.each<[string, () => void]>([
        ['un turno vivo', () => shiftRows.push({ businessId: 'b1', employeeId: ID })],
        ['un turno vivo en mayúsculas', () => shiftRows.push({ businessId: 'b2', employeeId: ID.toUpperCase() })],
        ['una copia justo en el corte', () => recordRows.push({ businessId: 'b1', employeeId: ID, endTime: CUTOFF })],
        ['una copia vigente en mayúsculas', () => recordRows.push({ businessId: 'b2', employeeId: ID.toUpperCase(), endTime: WITHIN })],
      ])('se conserva si queda %s, sea del negocio que sea', async (_caso, seed) => {
        seed()

        expect(await run()).toBe(0)
        expect(employeeRows).toHaveLength(1)
      })

      it.each<[string, Row]>([
        ['se le asigna un negocio', { businessId: 'b1' }],
        ['pierde la marca de anonimizada', { anonymizedAt: null }],
      ])('no se borra si %s antes de la escritura', async (_caso, change) => {
        const row = employeeRows[0]
        recordsCount.mockImplementation(async (filter) => {
          // La primera llamada es el recuento de conservados de la pasada.
          if (filter?.employeeId) Object.assign(row, change)
          return 0
        })

        expect(await run()).toBe(0)
        expect(employeeRows).toHaveLength(1)
      })
    })

    it('el reconciliador recibe el mismo instante con el que se calcula el corte', async () => {
      await run()

      expect(reconcileOrphanEmployees).toHaveBeenCalledWith(NOW)
    })
  })

  it('termina las supresiones pendientes en la misma pasada y las cuenta', async () => {
    // La marca de borrado (`users.deletionStartedAt`) deja la cuenta sin acceso
    // pero con la identidad viva: este cron es quien termina lo que un borrado
    // interrumpido dejó a medias.
    finishPendingDeletions.mockResolvedValue({ completed: ['cuenta-a'], pending: ['cuenta-b', 'cuenta-c'] })

    const response = await GET(request('Bearer secreto-de-prueba'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(finishPendingDeletions).toHaveBeenCalledTimes(1)
    // Una cerrada y dos que no se pueden cerrar: se declaran, no se dan por buenas.
    expect(body.data.deletions).toEqual({ completed: 1, pending: 2 })
  })

  it('reconcilia fichas huérfanas y devuelve el recuento de simulación en la respuesta', async () => {
    reconcileOrphanEmployees.mockResolvedValue({
      mode: 'simulacion',
      wouldDelete: 3,
      wouldDeleteByClass: { negocioInexistente: 2, sinPuntero: 1 },
      review: { atypical: 1, missingDate: 1 },
    })

    const response = await GET(request('Bearer secreto-de-prueba'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(reconcileOrphanEmployees).toHaveBeenCalledTimes(1)
    expect(body.data.orphanEmployees).toEqual({
      mode: 'simulacion',
      wouldDelete: 3,
      wouldDeleteByClass: { negocioInexistente: 2, sinPuntero: 1 },
      review: { atypical: 1, missingDate: 1 },
    })
  })

  it('con la purga aplicada devuelve el recuento de fichas borradas', async () => {
    reconcileOrphanEmployees.mockResolvedValue({
      mode: 'aplicar',
      deleted: 2,
      deletedByClass: { negocioInexistente: 2, sinPuntero: 0 },
      review: { atypical: 1, missingDate: 0 },
    })

    const response = await GET(request('Bearer secreto-de-prueba'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data.orphanEmployees).toEqual({
      mode: 'aplicar',
      deleted: 2,
      deletedByClass: { negocioInexistente: 2, sinPuntero: 0 },
      review: { atypical: 1, missingDate: 0 },
    })
  })

  it('no intenta cerrar supresiones sin el secreto de Vercel Cron', async () => {
    const response = await GET(request())

    expect(response.status).toBe(401)
    expect(finishPendingDeletions).not.toHaveBeenCalled()
    expect(reconcileOrphanEmployees).not.toHaveBeenCalled()
  })

  it('borra los registros que deja un negocio ya suprimido', async () => {
    // Carrera entre el cierre de turnos y la supresion de la cuenta: si la
    // cuenta se borra entre la lectura y la escritura, el registro se recrea y
    // se quedaria para siempre, porque la purga por fecha solo mira los que han
    // vencido. La misma pasada lo barre.
    const vivo = '64b000000000000000000001'
    const borrado = '64b000000000000000000099'
    recordsDistinct.mockResolvedValue([vivo, borrado])
    businessesFind.mockReturnValue(cursor([{ _id: new ObjectId(vivo) }]))
    recordsDeleteMany.mockResolvedValue({ deletedCount: 1 })

    const response = await GET(request('Bearer secreto-de-prueba'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(recordsDeleteMany).toHaveBeenCalledWith({ businessId: { $in: [borrado] } })
    expect(body.data.closedRecords.orphanBusinesses).toBeGreaterThan(0)
  })

  it('una purga cortada entre los dos borrados no recrea la copia con la fecha editable', async () => {
    // El turno se corrigio y su hora de fin ya no es la original: la copia
    // cerrada vencida conserva 2021, pero el turno vivo dice 2026. Si la purga
    // borrara primero la copia y se cortara antes de borrar el turno, la pasada
    // siguiente recrearia la copia con 2026 y el plazo se alargaria.
    const shiftId = '507f1f77bcf86cd799439091'
    const frozenEnd = new Date('2021-01-10T17:00:00.000Z')
    const editedEnd = new Date('2026-12-01T17:00:00.000Z')
    const shift = {
      _id: shiftId,
      businessId: 'b1',
      employeeId: '507f1f77bcf86cd799439011',
      startTime: new Date('2021-01-10T09:00:00.000Z'),
      endTime: editedEnd,
    }
    let shiftExists = true
    let storedRecords = [
      { shiftId, employeeId: '507f1f77bcf86cd799439011', endTime: frozenEnd },
    ]
    const insertedEndTimes: Date[] = []
    let interrupted = true
    let firstDone = false
    const gate = () => {
      if (!interrupted) return
      if (firstDone) throw new Error('proceso interrumpido')
      firstDone = true
    }

    shiftsFind.mockImplementation(() => cursor(shiftExists ? [shift] : []))
    shiftsDeleteMany.mockImplementation(async () => {
      gate()
      if (!shiftExists) return { deletedCount: 0 }
      shiftExists = false
      return { deletedCount: 1 }
    })
    recordsFind.mockImplementation(() => cursor(storedRecords.map((row) => ({ ...row }))))
    recordsBulkWrite.mockImplementation(async (
      operations: Array<{
        updateOne: {
          filter: { shiftId: string }
          update: { $setOnInsert: { shiftId: string; employeeId: string; endTime: Date } }
        }
      }>,
    ) => {
      let upsertedCount = 0
      for (const { updateOne } of operations) {
        if (!storedRecords.some((row) => row.shiftId === updateOne.filter.shiftId)) {
          const row = updateOne.update.$setOnInsert
          storedRecords.push({
            shiftId: row.shiftId,
            employeeId: row.employeeId,
            endTime: new Date(row.endTime),
          })
          insertedEndTimes.push(new Date(row.endTime))
          upsertedCount += 1
        }
      }
      return { upsertedCount }
    })
    recordsDeleteMany.mockImplementation(async (filter: { shiftId?: { $in?: string[] } }) => {
      gate()
      const ids = filter.shiftId?.$in ?? []
      const before = storedRecords.length
      storedRecords = storedRecords.filter((row) => !ids.includes(row.shiftId))
      return { deletedCount: before - storedRecords.length }
    })

    await expect(GET(request('Bearer secreto-de-prueba'))).rejects.toThrow('proceso interrumpido')

    // La pasada siguiente ya no encuentra turno que copiar y borra la copia
    // vencida que sobrevivio al corte.
    interrupted = false
    const response = await GET(request('Bearer secreto-de-prueba'))

    expect(response.status).toBe(200)
    expect(storedRecords).toEqual([])
    expect(insertedEndTimes).toEqual([])
    expect(shiftExists).toBe(false)
  })

  it('deja escrita la consulta para revisar las cuentas que siguen pendientes', () => {
    // Lo que la limpieza no puede cerrar (sin `businessId`, o con un negocio
    // que no es del dueño) sigue marcado. Revisarlo no puede depender de leer
    // logs a mano: la consulta queda documentada en la propia ruta.
    const source = readFileSync('app/api/cron/retention/route.ts', 'utf8')

    expect(source).toContain('db.users.find({ deletionStartedAt: { $exists: true } }')
  })
})
