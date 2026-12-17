import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { resolveAuth } from '@/lib/api/auth'

const { employeeFindOne, shiftFindOne, shiftFindOneAndUpdate, shiftDeleteOne, recordsFindOne, recordsUpdateOne, lockMocks, sessionMocks } = vi.hoisted(() => {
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
    shiftDeleteOne: vi.fn(),
    recordsFindOne: vi.fn(async (): Promise<{ _id: string } | null> => null),
    recordsUpdateOne: vi.fn(async () => ({ matchedCount: 1, upsertedCount: 0 })),
    lockMocks,
    sessionMocks,
  }
})

vi.mock('@/lib/api/auth', () => ({ resolveAuth: vi.fn() }))
vi.mock('@/lib/mongodb/client', () => ({ connectDB: vi.fn(async () => undefined) }))
vi.mock('@/lib/mongodb/models/Employee', () => ({ Employee: { findOne: employeeFindOne } }))
vi.mock('@/lib/mongodb/models/SchedulingLock', () => ({ SchedulingLock: lockMocks }))
vi.mock('@/lib/mongodb/models/Shift', () => {
  class FakeShift {}
  ;(FakeShift as unknown as { findOne: typeof shiftFindOne }).findOne = shiftFindOne
  ;(FakeShift as unknown as { findOneAndUpdate: typeof shiftFindOneAndUpdate }).findOneAndUpdate =
    shiftFindOneAndUpdate
  ;(FakeShift as unknown as { deleteOne: typeof shiftDeleteOne }).deleteOne = shiftDeleteOne
  ;(FakeShift as unknown as { db: unknown }).db = {
    db: {
      collection: () => ({ findOne: recordsFindOne, updateOne: recordsUpdateOne }),
    },
  }
  return { Shift: FakeShift }
})

import { DELETE, GET, PUT } from './route'

const UPPER_ID = '507F1F77BCF86CD799439011'
const LOWER_ID = UPPER_ID.toLowerCase()
const SHIFT_ID = '507f1f77bcf86cd799439099'

const query = (result: unknown) => ({
  select: () => Promise.resolve(result),
  session: () => Promise.resolve(result),
})

const context = { params: Promise.resolve({ id: SHIFT_ID }) } as unknown as RouteContext<'/api/shifts/[id]'>

const request = () =>
  new NextRequest(`http://localhost/api/shifts/${SHIFT_ID}`, {
    method: 'PUT',
    body: JSON.stringify({
      startTime: '2027-09-13T09:00:00.000Z',
      endTime: '2027-09-13T17:00:00.000Z',
    }),
  })

describe('PUT /api/shifts/[id] con employeeId historico en mayusculas', () => {
  beforeEach(() => {
    vi.mocked(resolveAuth).mockReset()
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', authType: 'session' })
    employeeFindOne.mockReset()
    shiftFindOne.mockReset()
    shiftFindOneAndUpdate.mockReset()
    lockMocks.init.mockReset()
    lockMocks.findOneAndUpdate.mockReset()
    lockMocks.updateOne.mockReset()
    lockMocks.deleteOne.mockReset()
    lockMocks.db.startSession.mockReset()
    sessionMocks.withTransaction.mockReset()
    sessionMocks.endSession.mockReset()

    const initial = { employeeId: UPPER_ID }
    const current = {
      _id: LOWER_ID,
      employeeId: UPPER_ID,
      startTime: new Date('2027-09-12T09:00:00.000Z'),
      endTime: new Date('2027-09-12T17:00:00.000Z'),
      __v: 0,
    }
    shiftFindOne.mockImplementationOnce(() => query(initial))
    shiftFindOne.mockImplementation((filter: { startTime?: unknown }) =>
      'startTime' in filter ? query(null) : query(current)
    )
    employeeFindOne.mockImplementation(() => query({ _id: { toString: () => LOWER_ID } }))
    shiftFindOneAndUpdate.mockImplementation(async (_filter, update) => ({
      _id: SHIFT_ID,
      ...update.$set,
    }))

    lockMocks.init.mockResolvedValue(undefined)
    lockMocks.findOneAndUpdate.mockImplementation(async (filter: { key: string }) => ({ key: filter.key }))
    lockMocks.updateOne.mockResolvedValue({ matchedCount: 1 })
    lockMocks.deleteOne.mockResolvedValue({ deletedCount: 1 })
    lockMocks.db.startSession.mockResolvedValue(sessionMocks)
    sessionMocks.withTransaction.mockImplementation(async (operation: () => unknown) => operation())
    sessionMocks.endSession.mockResolvedValue(undefined)
  })

  it('bloquea por el id canonico y guarda el employeeId en minusculas', async () => {
    const response = await PUT(request(), context)

    expect(response.status).toBe(200)
    const keys = lockMocks.findOneAndUpdate.mock.calls.map(
      (call) => (call[0] as { key: string }).key
    )
    expect(keys).toEqual([`b1:${LOWER_ID}`])
    const update = shiftFindOneAndUpdate.mock.calls[0][1] as { $set: { employeeId: string } }
    expect(update.$set.employeeId).toBe(LOWER_ID)
  })

  it('devuelve 409 si el turno movido solapa con otro del mismo empleado', async () => {
    shiftFindOne.mockReset()
    const initial = { employeeId: UPPER_ID }
    const current = {
      _id: LOWER_ID,
      employeeId: UPPER_ID,
      startTime: new Date('2027-09-12T09:00:00.000Z'),
      endTime: new Date('2027-09-12T17:00:00.000Z'),
      __v: 0,
    }
    shiftFindOne.mockImplementationOnce(() => query(initial))
    shiftFindOne.mockImplementation((filter: { startTime?: unknown }) =>
      'startTime' in filter ? query({ _id: { toString: () => 'shift-2' } }) : query(current)
    )

    const response = await PUT(request(), context)

    expect(response.status).toBe(409)
    expect(shiftFindOne).toHaveBeenCalledWith(
      expect.objectContaining({ employeeId: LOWER_ID, businessId: 'b1' })
    )
    expect(shiftFindOneAndUpdate).not.toHaveBeenCalled()
  })
})

describe('app/api/shifts/[id] con un id o un cuerpo que no valen', () => {
  beforeEach(() => {
    vi.mocked(resolveAuth).mockReset()
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', authType: 'session' })
    employeeFindOne.mockReset()
    shiftFindOne.mockReset()
    shiftFindOneAndUpdate.mockReset()
  })

  it.each([
    ['GET', () => GET(getRequest(), malformedContext)],
    ['PUT', () => PUT(putRequest(), malformedContext)],
    ['DELETE', () => DELETE(getRequest(), malformedContext)],
  ])('%s con un id mal formado responde 404 sin consultar', async (_method, call) => {
    const response = await call()

    expect(response.status).toBe(404)
    expect(shiftFindOne).not.toHaveBeenCalled()
    expect(shiftFindOneAndUpdate).not.toHaveBeenCalled()
    expect(employeeFindOne).not.toHaveBeenCalled()
  })

  it('PUT con un cuerpo que no es JSON responde 400 sin consultar', async () => {
    const response = await PUT(
      new NextRequest(`http://localhost/api/shifts/${SHIFT_ID}`, { method: 'PUT', body: '{' }),
      context,
    )

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      success: false,
      error: 'El cuerpo de la petición no es un JSON válido',
    })
    expect(shiftFindOne).not.toHaveBeenCalled()
  })
})

describe('registro de jornada: no se borra a mano y cada correccion deja la version anterior', () => {
  const PAST = {
    _id: LOWER_ID,
    employeeId: UPPER_ID,
    startTime: new Date('2026-01-10T09:00:00.000Z'),
    endTime: new Date('2026-01-10T17:00:00.000Z'),
    type: 'shift',
    notes: 'sin coche',
    __v: 0,
  }
  // Un turno abierto: su hora de fin aun no ha llegado, asi que se puede mover.
  const OPEN = {
    _id: LOWER_ID,
    employeeId: UPPER_ID,
    startTime: new Date(Date.now() + 24 * 60 * 60 * 1000),
    endTime: new Date(Date.now() + 30 * 60 * 60 * 1000),
    type: 'shift',
    notes: 'sin coche',
    __v: 0,
  }
  const futureShift = () => ({
    _id: LOWER_ID,
    employeeId: UPPER_ID,
    startTime: new Date(Date.now() + 24 * 60 * 60 * 1000),
    endTime: new Date(Date.now() + 30 * 60 * 60 * 1000),
    type: 'shift',
    __v: 0,
  })

  const deleteRequest = () =>
    new NextRequest(`http://localhost/api/shifts/${SHIFT_ID}`, { method: 'DELETE' })

  const putBody = (body: Record<string, unknown>) =>
    new NextRequest(`http://localhost/api/shifts/${SHIFT_ID}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    })

  /** Primera consulta (solo employeeId), consulta dentro del candado y solape. */
  function arm(current: unknown) {
    shiftFindOne.mockImplementationOnce(() => query({ employeeId: UPPER_ID }))
    shiftFindOne.mockImplementation((filter: { startTime?: unknown }) =>
      'startTime' in filter ? query(null) : query(current)
    )
  }

  beforeEach(() => {
    vi.mocked(resolveAuth).mockReset()
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', userId: 'u1', authType: 'session' })
    employeeFindOne.mockReset()
    shiftFindOne.mockReset()
    shiftFindOneAndUpdate.mockReset()
    shiftDeleteOne.mockReset()
    recordsUpdateOne.mockClear()
    recordsFindOne.mockReset()
    recordsFindOne.mockResolvedValue(null)
    lockMocks.init.mockReset()
    lockMocks.findOneAndUpdate.mockReset()
    lockMocks.updateOne.mockReset()
    lockMocks.deleteOne.mockReset()
    lockMocks.db.startSession.mockReset()
    sessionMocks.withTransaction.mockReset()
    sessionMocks.endSession.mockReset()

    employeeFindOne.mockImplementation(() => query({ _id: { toString: () => LOWER_ID } }))
    shiftFindOneAndUpdate.mockImplementation(async (_filter, update) => ({
      _id: SHIFT_ID,
      ...(update as { $set: Record<string, unknown> }).$set,
    }))
    shiftDeleteOne.mockResolvedValue({ deletedCount: 1 })

    lockMocks.init.mockResolvedValue(undefined)
    lockMocks.findOneAndUpdate.mockImplementation(async (filter: { key: string }) => ({ key: filter.key }))
    lockMocks.updateOne.mockResolvedValue({ matchedCount: 1 })
    lockMocks.deleteOne.mockResolvedValue({ deletedCount: 1 })
    lockMocks.db.startSession.mockResolvedValue(sessionMocks)
    sessionMocks.withTransaction.mockImplementation(async (operation: () => unknown) => operation())
    sessionMocks.endSession.mockResolvedValue(undefined)
  })

  it('DELETE de un turno ya terminado responde 409 y no toca la base', async () => {
    arm(PAST)

    const response = await DELETE(deleteRequest(), context)

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      success: false,
      error: expect.stringContaining('cuatro años'),
    })
    expect(shiftDeleteOne).not.toHaveBeenCalled()
  })

  it('DELETE de un turno que aun no ha terminado sigue borrando', async () => {
    arm(futureShift())

    const response = await DELETE(deleteRequest(), context)

    expect(response.status).toBe(200)
    expect(shiftDeleteOne).toHaveBeenCalledTimes(1)
  })

  it('DELETE no borra un turno con la copia cerrada aunque su salida nueva quede en el futuro', async () => {
    // Se corrigio la salida de un turno ya cerrado y la hora nueva es futura:
    // la fecha ya no basta para saber que es registro de jornada, pero la copia
    // cerrada sigue existiendo.
    arm(futureShift())
    recordsFindOne.mockResolvedValueOnce({ _id: 'registro-cerrado' })

    const response = await DELETE(deleteRequest(), context)

    expect(response.status).toBe(409)
    expect(shiftDeleteOne).not.toHaveBeenCalled()
  })

  it('PUT guarda la version anterior con fecha, autor y motivo', async () => {
    arm(OPEN)

    const response = await PUT(
      putBody({
        startTime: '2026-01-10T10:00:00.000Z',
        endTime: '2026-01-10T18:00:00.000Z',
        reason: '  se corrige la hora de entrada  ',
      }),
      context,
    )

    expect(response.status).toBe(200)
    const update = shiftFindOneAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>
      $push: { corrections: Record<string, unknown> }
    }
    // El motivo no es un campo del turno: viaja con la version anterior.
    expect(update.$set).not.toHaveProperty('reason')
    expect(update.$push.corrections).toMatchObject({
      by: 'u1',
      reason: 'se corrige la hora de entrada',
      employeeId: UPPER_ID,
      startTime: OPEN.startTime,
      endTime: OPEN.endTime,
    })
    // El registro de jornada no conserva notas ni el tipo de ausencia: una baja
    // es dato de salud y no debe quedarse anos en el historial de correcciones.
    expect(update.$push.corrections).not.toHaveProperty('notes')
    expect(update.$push.corrections).not.toHaveProperty('type')
    expect(update.$push.corrections.at).toBeInstanceOf(Date)
  })

  it('PUT de un turno cerrado no puede mover la hora de fin', async () => {
    arm(PAST)

    const response = await PUT(putBody({ endTime: '2026-01-10T18:00:00.000Z' }), context)

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      success: false,
      error: expect.stringContaining('registro de jornada'),
    })
    expect(shiftFindOneAndUpdate).not.toHaveBeenCalled()
  })

  it('PUT de un turno cerrado sigue corrigiendo el resto de datos con su motivo', async () => {
    arm(PAST)

    const response = await PUT(
      putBody({ startTime: '2026-01-10T10:00:00.000Z', reason: 'entro a las 10' }),
      context,
    )

    expect(response.status).toBe(200)
    const update = shiftFindOneAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>
      $push: { corrections: Record<string, unknown> }
    }
    expect(update.$set.endTime).toEqual(PAST.endTime)
    expect(update.$push.corrections).toMatchObject({
      reason: 'entro a las 10',
      startTime: PAST.startTime,
      endTime: PAST.endTime,
    })
  })

  it('PUT de un turno cerrado corrige la salida si se escribe el motivo', async () => {
    arm(PAST)

    const response = await PUT(
      putBody({ endTime: '2026-01-10T18:00:00.000Z', reason: 'salio a las 18, no a las 17' }),
      context,
    )

    expect(response.status).toBe(200)
    const update = shiftFindOneAndUpdate.mock.calls[0][1] as {
      $set: Record<string, unknown>
      $push: { corrections: Record<string, unknown> }
    }
    // La correccion se guarda con la version anterior, incluida la hora de fin
    // que se esta cambiando: el rastro queda completo.
    expect(update.$set.endTime).toEqual(new Date('2026-01-10T18:00:00.000Z'))
    expect(update.$push.corrections).toMatchObject({
      reason: 'salio a las 18, no a las 17',
      endTime: PAST.endTime,
    })
    // El plazo de conservacion se congela con la hora original, no con la
    // corregida: si no, la primera correccion decidiria cuanto se guarda.
    expect(recordsUpdateOne).toHaveBeenCalledTimes(1)
    const [, record] = recordsUpdateOne.mock.calls[0] as unknown as [
      unknown,
      { $setOnInsert: { endTime: Date; shiftId: string } },
    ]
    expect(record.$setOnInsert.endTime).toEqual(PAST.endTime)
    // Y la clave es la del documento, no la grafia de la URL: si la peticion
    // trae el id en mayusculas, el registro debe seguir siendo el mismo.
    expect(record.$setOnInsert.shiftId).toBe(LOWER_ID)
  })

  it('PUT de un turno cerrado reasignado congela la copia con el empleado original y sus horas', async () => {
    const NEW_ID = '507f1f77bcf86cd799439012'
    arm(PAST)
    employeeFindOne.mockImplementationOnce(() => query({ _id: { toString: () => NEW_ID } }))
    recordsUpdateOne.mockClear()

    const response = await PUT(
      putBody({
        employeeId: NEW_ID,
        endTime: '2026-01-10T18:00:00.000Z',
        reason: 'se reasigna a otra persona',
      }),
      context,
    )

    expect(response.status).toBe(200)
    const update = shiftFindOneAndUpdate.mock.calls[0][1] as { $set: Record<string, unknown> }
    // El turno vivo pasa al empleado nuevo...
    expect(update.$set.employeeId).toBe(NEW_ID)
    // ...pero la copia cerrada es el registro de jornada de quien lo trabajo:
    // empleado original canonicalizado, no el nuevo, y sus horas originales.
    expect(recordsUpdateOne).toHaveBeenCalledTimes(1)
    const [, record] = recordsUpdateOne.mock.calls[0] as unknown as [
      unknown,
      { $setOnInsert: { employeeId: string; startTime: Date; endTime: Date } },
    ]
    expect(record.$setOnInsert.employeeId).toBe(LOWER_ID)
    expect(record.$setOnInsert.startTime).toEqual(PAST.startTime)
    expect(record.$setOnInsert.endTime).toEqual(PAST.endTime)
  })

  it('PUT de un turno cerrado que solo cambia el empleado congela la copia original', async () => {
    const NEW_ID = '507f1f77bcf86cd799439012'
    arm(PAST)
    employeeFindOne.mockImplementationOnce(() => query({ _id: { toString: () => NEW_ID } }))
    recordsUpdateOne.mockClear()

    const response = await PUT(
      putBody({ employeeId: NEW_ID, reason: 'se reasigna a otra persona' }),
      context,
    )

    expect(response.status).toBe(200)
    expect(recordsUpdateOne).toHaveBeenCalledTimes(1)
    const [filter, record] = recordsUpdateOne.mock.calls[0] as unknown as [
      { shiftId: string },
      { $setOnInsert: { employeeId: string; startTime: Date; endTime: Date }; $set?: unknown },
    ]
    expect(filter).toEqual({ shiftId: LOWER_ID })
    // La copia conserva a quien trabajo el turno y sus horas, y no se pisa si ya existe.
    expect(record.$setOnInsert.employeeId).toBe(LOWER_ID)
    expect(record.$setOnInsert.startTime).toEqual(PAST.startTime)
    expect(record.$setOnInsert.endTime).toEqual(PAST.endTime)
    expect(record).not.toHaveProperty('$set')
  })

  it('PUT de un turno cerrado que solo cambia el inicio congela la copia original', async () => {
    arm(PAST)
    recordsUpdateOne.mockClear()

    const response = await PUT(
      putBody({ startTime: '2026-01-10T10:00:00.000Z', reason: 'entro a las 10' }),
      context,
    )

    expect(response.status).toBe(200)
    expect(recordsUpdateOne).toHaveBeenCalledTimes(1)
    const [, record] = recordsUpdateOne.mock.calls[0] as unknown as [
      { shiftId: string },
      { $setOnInsert: { employeeId: string; startTime: Date; endTime: Date } },
    ]
    expect(record.$setOnInsert.employeeId).toBe(LOWER_ID)
    expect(record.$setOnInsert.startTime).toEqual(PAST.startTime)
    expect(record.$setOnInsert.endTime).toEqual(PAST.endTime)
  })

  it('PUT de un turno que aun no ha terminado si puede mover la hora de fin', async () => {
    arm(OPEN)
    const later = new Date(OPEN.endTime.getTime() + 60 * 60 * 1000).toISOString()

    const response = await PUT(putBody({ endTime: later }), context)

    expect(response.status).toBe(200)
    const update = shiftFindOneAndUpdate.mock.calls[0][1] as { $set: { endTime: Date } }
    expect(update.$set.endTime).toEqual(new Date(later))
  })

  it('PUT sin motivo no inventa uno', async () => {
    arm(PAST)

    await PUT(putBody({ notes: 'cambio con Marta' }), context)

    const update = shiftFindOneAndUpdate.mock.calls[0][1] as {
      $push: { corrections: Record<string, unknown> }
    }
    expect(update.$push.corrections).not.toHaveProperty('reason')
    expect(update.$push.corrections).not.toHaveProperty('notes')
    expect(update.$push.corrections).not.toHaveProperty('type')
    expect(update.$push.corrections).toMatchObject({
      by: 'u1',
      employeeId: UPPER_ID,
      startTime: PAST.startTime,
      endTime: PAST.endTime,
    })
  })

  it('las correcciones no guardan las notas ni el tipo de ausencia', async () => {
    const sick = { ...PAST, type: 'sick_leave', notes: 'parte medico: lumbalgia' }
    arm(sick)

    const response = await PUT(
      putBody({ startTime: '2026-01-10T10:00:00.000Z', reason: 'entro a las 10' }),
      context,
    )

    expect(response.status).toBe(200)
    const update = shiftFindOneAndUpdate.mock.calls[0][1] as {
      $push: { corrections: Record<string, unknown> }
    }
    const correction = update.$push.corrections
    expect(correction).not.toHaveProperty('notes')
    expect(correction).not.toHaveProperty('type')
    expect(JSON.stringify(correction)).not.toContain('lumbalgia')
    expect(correction).toMatchObject({
      by: 'u1',
      reason: 'entro a las 10',
      employeeId: UPPER_ID,
      startTime: sick.startTime,
      endTime: sick.endTime,
    })
    expect(correction.at).toBeInstanceOf(Date)
  })

  it('la clave de API recibe el detalle sin las notas de salud', async () => {
    vi.mocked(resolveAuth).mockResolvedValue({ businessId: 'b1', authType: 'api_key' })
    shiftFindOne.mockReturnValue({ lean: async () => PAST })

    const response = await GET(getRequest(), context)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.data).not.toHaveProperty('notes')
    expect(JSON.stringify(body)).not.toContain('sin coche')
  })

  it('la sesion humana sigue viendo las notas', async () => {
    shiftFindOne.mockReturnValue({ lean: async () => PAST })

    const body = await (await GET(getRequest(), context)).json()

    expect(body.data.notes).toBe('sin coche')
  })
})

function getRequest() {
  return new NextRequest(`http://localhost/api/shifts/${SHIFT_ID}`, { method: 'GET' })
}

function putRequest() {
  return new NextRequest(`http://localhost/api/shifts/${SHIFT_ID}`, {
    method: 'PUT',
    body: JSON.stringify({
      startTime: '2026-09-13T09:00:00.000Z',
      endTime: '2026-09-13T17:00:00.000Z',
    }),
  })
}

const malformedContext = {
  params: Promise.resolve({ id: 'no-es-un-objectid' }),
} as unknown as RouteContext<'/api/shifts/[id]'>
