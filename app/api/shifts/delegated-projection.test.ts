import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { resolveAuth } from '@/lib/api/auth'

const {
  employeeFindOne,
  shiftFindOne,
  shiftFindOneAndUpdate,
  shiftFind,
  shiftCount,
  shiftDocs,
  shiftSave,
  lockMocks,
  sessionMocks,
} = vi.hoisted(() => {
  const sessionMocks = { withTransaction: vi.fn(), endSession: vi.fn() }
  const lockMocks = {
    init: vi.fn(),
    findOneAndUpdate: vi.fn(),
    updateOne: vi.fn(),
    deleteOne: vi.fn(),
    db: { startSession: vi.fn() },
  }
  return {
    employeeFindOne: vi.fn(),
    shiftFindOne: vi.fn(),
    shiftFindOneAndUpdate: vi.fn(),
    shiftFind: vi.fn(),
    shiftCount: vi.fn(),
    shiftDocs: [] as Array<Record<string, unknown>>,
    shiftSave: vi.fn(),
    lockMocks,
    sessionMocks,
  }
})

vi.mock('@/lib/api/auth', () => ({ resolveAuth: vi.fn() }))
vi.mock('@/lib/mongodb/client', () => ({ connectDB: vi.fn(async () => undefined) }))
vi.mock('@/lib/mongodb/models/Employee', () => ({ Employee: { findOne: employeeFindOne } }))
vi.mock('@/lib/mongodb/models/SchedulingLock', () => ({ SchedulingLock: lockMocks }))
vi.mock('@/lib/mongodb/models/Shift', () => {
  class FakeShift {
    constructor(doc: Record<string, unknown>) {
      Object.assign(this, doc)
      shiftDocs.push(doc)
    }

    save = shiftSave
  }
  ;(FakeShift as unknown as { findOne: typeof shiftFindOne }).findOne = shiftFindOne
  ;(FakeShift as unknown as { findOneAndUpdate: typeof shiftFindOneAndUpdate }).findOneAndUpdate =
    shiftFindOneAndUpdate
  ;(FakeShift as unknown as { find: typeof shiftFind }).find = shiftFind
  ;(FakeShift as unknown as { countDocuments: typeof shiftCount }).countDocuments = shiftCount
  return { Shift: FakeShift }
})

import { GET as listShifts, POST as createShift } from './route'
import { GET as getShift, PUT as updateShift } from './[id]/route'

const EMPLOYEE_ID = '507f1f77bcf86cd799439011'
const SHIFT_ID = '507f1f77bcf86cd799439099'
const context = { params: Promise.resolve({ id: SHIFT_ID }) } as unknown as RouteContext<'/api/shifts/[id]'>

/** Un turno de baja con la nota clinica y una correccion que tambien la lleva. */
const sickRow = () => ({
  _id: SHIFT_ID,
  employeeId: EMPLOYEE_ID,
  type: 'sick_leave',
  notes: 'parte medico: lumbalgia',
  corrections: [
    {
      at: new Date('2026-01-02T08:00:00.000Z'),
      by: 'u1',
      employeeId: EMPLOYEE_ID,
      startTime: new Date('2026-01-01T09:00:00.000Z'),
      endTime: new Date('2026-01-01T17:00:00.000Z'),
      type: 'sick_leave',
      notes: 'diagnostico anterior',
    },
  ],
  startTime: new Date('2026-01-10T09:00:00.000Z'),
  endTime: new Date('2026-01-10T17:00:00.000Z'),
  __v: 0,
})

const query = (result: unknown) => ({
  select: () => Promise.resolve(result),
  session: () => Promise.resolve(result),
  lean: async () => result,
})

const listRequest = (search = '') => new NextRequest(`http://localhost/api/shifts${search}`)
const detailRequest = () =>
  new NextRequest(`http://localhost/api/shifts/${SHIFT_ID}`)
const putRequest = (body: Record<string, unknown>) =>
  new NextRequest(`http://localhost/api/shifts/${SHIFT_ID}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
const postRequest = () =>
  new NextRequest('http://localhost/api/shifts', {
    method: 'POST',
    body: JSON.stringify({
      employeeId: EMPLOYEE_ID,
      startTime: '2026-01-10T09:00:00.000Z',
      endTime: '2026-01-10T17:00:00.000Z',
      type: 'sick_leave',
      notes: 'parte medico: lumbalgia',
    }),
  })

/** La clave delegada no debe poder distinguir una baja de otra ausencia. */
function expectNoHealthData(body: { data: Record<string, unknown> }) {
  expect(body.data).not.toHaveProperty('notes')
  expect(body.data).not.toHaveProperty('corrections')
  expect(body.data.type).not.toBe('sick_leave')
  const raw = JSON.stringify(body)
  expect(raw).not.toContain('lumbalgia')
  expect(raw).not.toContain('diagnostico anterior')
  expect(raw).not.toContain('sick_leave')
}

describe('proyeccion unica de planificacion para la clave delegada', () => {
  beforeEach(() => {
    vi.mocked(resolveAuth).mockReset()
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', authType: 'api_key' })
    employeeFindOne.mockReset()
    shiftFindOne.mockReset()
    shiftFindOneAndUpdate.mockReset()
    shiftFind.mockReset()
    shiftCount.mockReset()
    shiftSave.mockReset()
    shiftSave.mockResolvedValue(undefined)
    shiftDocs.length = 0
    lockMocks.init.mockReset()
    lockMocks.findOneAndUpdate.mockReset()
    lockMocks.updateOne.mockReset()
    lockMocks.deleteOne.mockReset()
    lockMocks.db.startSession.mockReset()
    sessionMocks.withTransaction.mockReset()
    sessionMocks.endSession.mockReset()

    const chain = { sort: () => chain, skip: () => chain, limit: () => chain, lean: async () => [sickRow()] }
    shiftFind.mockReturnValue(chain)
    shiftCount.mockResolvedValue(1)
    shiftFindOne.mockReturnValue(query(sickRow()))
    employeeFindOne.mockImplementation(() => query({ _id: { toString: () => EMPLOYEE_ID } }))
    shiftFindOneAndUpdate.mockImplementation(async (_filter, update) => ({
      ...sickRow(),
      ...(update as { $set: Record<string, unknown> }).$set,
    }))

    lockMocks.init.mockResolvedValue(undefined)
    lockMocks.findOneAndUpdate.mockImplementation(async (filter: { key: string }) => ({ key: filter.key }))
    lockMocks.updateOne.mockResolvedValue({ matchedCount: 1 })
    lockMocks.deleteOne.mockResolvedValue({ deletedCount: 1 })
    lockMocks.db.startSession.mockResolvedValue(sessionMocks)
    sessionMocks.withTransaction.mockImplementation(async (operation: () => unknown) => operation())
    sessionMocks.endSession.mockResolvedValue(undefined)
  })

  it('GET del listado no entrega notas, historial ni la categoria medica', async () => {
    const body = await (await listShifts(listRequest())).json()

    expect(body.data).toHaveLength(1)
    expectNoHealthData({ data: body.data[0] })
    expect(body.data[0]).toMatchObject({ _id: SHIFT_ID, employeeId: EMPLOYEE_ID })
  })

  it('GET del detalle no entrega notas, historial ni la categoria medica', async () => {
    const response = await getShift(detailRequest(), context)

    expect(response.status).toBe(200)
    expectNoHealthData(await response.json())
  })

  it('PUT no devuelve la version anterior ni la categoria medica', async () => {
    shiftFindOne.mockReset()
    shiftFindOne.mockImplementationOnce(() => query({ employeeId: EMPLOYEE_ID }))
    shiftFindOne.mockImplementation((filter: { startTime?: unknown }) =>
      'startTime' in filter ? query(null) : query(sickRow())
    )

    const response = await updateShift(putRequest({ notes: 'cambio de turno' }), context)

    expect(response.status).toBe(200)
    expectNoHealthData(await response.json())
  })

  it('POST responde con la proyeccion aunque el turno guardado conserva su categoria', async () => {
    shiftFindOne.mockImplementation(() => query(null))

    const response = await createShift(postRequest())

    expect(response.status).toBe(201)
    expectNoHealthData(await response.json())
    // En la base sigue siendo una baja: se proyecta la respuesta, no se falsea el dato.
    expect(shiftDocs[0].type).toBe('sick_leave')
  })

  it('la sesion humana sigue viendo las notas y la categoria real', async () => {
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', userId: 'u1', authType: 'session' })

    const body = await (await getShift(detailRequest(), context)).json()

    expect(body.data.type).toBe('sick_leave')
    expect(body.data.notes).toBe('parte medico: lumbalgia')
    expect(body.data.corrections).toHaveLength(1)
  })

  it('la clave delegada no puede filtrar por la categoria medica para deducir quien esta de baja', async () => {
    const response = await listShifts(listRequest('?type=sick_leave'))

    expect(response.status).toBe(400)
    expect(shiftFind).not.toHaveBeenCalled()
  })

  it('tampoco puede pedir vacaciones o permiso por separado: el que falta es la baja', async () => {
    // Con `vacation` y `time_off` uno a uno, quien no sale en ninguno esta de
    // baja. La clave delegada solo distingue trabajo de ausencia.
    for (const type of ['vacation', 'time_off']) {
      const response = await listShifts(listRequest(`?type=${type}`))

      expect(response.status).toBe(400)
    }
    expect(shiftFind).not.toHaveBeenCalled()
  })

  it('la clave delegada si puede pedir el grupo de ausencias', async () => {
    const response = await listShifts(listRequest('?type=unavailable'))

    expect(response.status).toBe(200)
    const filter = shiftFind.mock.calls[0][0] as { type?: unknown }
    expect(filter.type).toEqual({ $ne: 'shift' })
  })

  it('la etiqueta generica no se puede devolver como tipo real', async () => {
    const response = await updateShift(putRequest({ type: 'unavailable' }), context)

    expect(response.status).toBe(400)
    expect(shiftFindOneAndUpdate).not.toHaveBeenCalled()
  })
})
