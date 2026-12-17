import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { ObjectId, type Filter } from 'mongodb'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  businessFindOne: vi.fn(),
  businessDeleteOne: vi.fn(),
  employeeFind: vi.fn(),
  employeeDeleteMany: vi.fn(),
  employeeCount: vi.fn(),
  shiftDeleteMany: vi.fn(),
  shiftCount: vi.fn(),
  apiKeyDeleteMany: vi.fn(),
  lockDeleteMany: vi.fn(),
  usersDeleteOne: vi.fn(),
  usersUpdateOne: vi.fn(),
  usersFindOne: vi.fn(),
  accountsDeleteMany: vi.fn(),
  sessionsDeleteMany: vi.fn(),
  shiftRecordDeleteMany: vi.fn(),
}))

vi.mock('@/auth', () => ({ auth: mocks.auth }))
vi.mock('@/lib/mongodb/client', () => ({
  connectDB: vi.fn(async () => undefined),
  clientPromise: Promise.resolve({
    db: () => ({
      collection: (name: string) => {
        if (name === 'users')
          return { findOne: mocks.usersFindOne, deleteOne: mocks.usersDeleteOne, updateOne: mocks.usersUpdateOne }
        if (name === 'accounts') return { deleteMany: mocks.accountsDeleteMany }
        if (name === 'sessions') return { deleteMany: mocks.sessionsDeleteMany }
        if (name === 'shiftrecords') return { deleteMany: mocks.shiftRecordDeleteMany }
        throw new Error(`Colección inesperada: ${name}`)
      },
    }),
  }),
}))
vi.mock('@/lib/mongodb/models/Business', () => ({
  Business: { findOne: mocks.businessFindOne, deleteOne: mocks.businessDeleteOne },
}))
vi.mock('@/lib/mongodb/models/Employee', () => ({
  Employee: { find: mocks.employeeFind, deleteMany: mocks.employeeDeleteMany, countDocuments: mocks.employeeCount },
}))
vi.mock('@/lib/mongodb/models/Shift', () => ({
  Shift: { deleteMany: mocks.shiftDeleteMany, countDocuments: mocks.shiftCount },
}))
vi.mock('@/lib/mongodb/models/ApiKey', () => ({ ApiKey: { deleteMany: mocks.apiKeyDeleteMany } }))
vi.mock('@/lib/mongodb/models/SchedulingLock', () => ({ SchedulingLock: { deleteMany: mocks.lockDeleteMany } }))

import { DELETE, GET } from './route'

const OWNER = new ObjectId().toHexString()
const INTRUDER = new ObjectId().toHexString()
const BUSINESS_ID = new ObjectId()
const OTHER_BUSINESS_ID = new ObjectId().toHexString()
const BUSINESS_NAME = 'Bar Pepe'

// Una sesión recién abierta: la que se acaba de autenticar. El sello `authAt`
// lo pone el callback `jwt` al iniciar sesión.
function session(id: string = OWNER, ageMs = 0) {
  return { user: { id, authAt: Date.now() - ageMs } }
}

function storedBusiness(overrides: Record<string, unknown> = {}) {
  return { _id: BUSINESS_ID, ownerId: OWNER, name: BUSINESS_NAME, ...overrides }
}

function findOneReturns(value: unknown) {
  mocks.businessFindOne.mockReturnValue({ lean: async () => value })
}

function deleteRequest(body: unknown = { confirmName: BUSINESS_NAME }) {
  return new NextRequest('http://localhost/api/account', {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue(session())
  findOneReturns(storedBusiness())
  // La cuenta no guarda negocio salvo que el alta lo haya escrito.
  mocks.usersFindOne.mockResolvedValue(null)
  for (const remove of [
    mocks.businessDeleteOne,
    mocks.employeeDeleteMany,
    mocks.shiftDeleteMany,
    mocks.apiKeyDeleteMany,
    mocks.lockDeleteMany,
    mocks.usersDeleteOne,
    mocks.accountsDeleteMany,
    mocks.sessionsDeleteMany,
  ]) {
    remove.mockResolvedValue({ deletedCount: 1 })
  }
  mocks.usersUpdateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 })
})

describe('DELETE /api/account', () => {
  it('responde 401 sin sesión y no borra nada', async () => {
    mocks.auth.mockResolvedValue(null)

    const response = await DELETE(deleteRequest())

    expect(response.status).toBe(401)
    expect(mocks.apiKeyDeleteMany).not.toHaveBeenCalled()
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
    expect(mocks.shiftDeleteMany).not.toHaveBeenCalled()
    expect(mocks.businessDeleteOne).not.toHaveBeenCalled()
    expect(mocks.usersDeleteOne).not.toHaveBeenCalled()
  })

  it('con una sesión de más de diez minutos responde 403 reauth y no borra nada', async () => {
    // Sesión robada o dejada abierta: saber el nombre del negocio no basta para
    // un borrado irreversible. Ni siquiera se consulta el negocio.
    mocks.auth.mockResolvedValue(session(OWNER, 11 * 60 * 1000))

    const response = await DELETE(deleteRequest())

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ success: false, details: { reason: 'reauth' } })
    expect(mocks.businessFindOne).not.toHaveBeenCalled()
    expect(mocks.apiKeyDeleteMany).not.toHaveBeenCalled()
    expect(mocks.usersDeleteOne).not.toHaveBeenCalled()
    expect(mocks.accountsDeleteMany).not.toHaveBeenCalled()
    expect(mocks.businessDeleteOne).not.toHaveBeenCalled()
  })

  it('sin sello de entrada en la sesión responde 403 reauth: no se puede probar que sea reciente', async () => {
    // Tokens emitidos antes de que existiera `authAt`: no hay forma de saber su
    // antigüedad, así que se pide volver a entrar.
    mocks.auth.mockResolvedValue({ user: { id: OWNER } })

    const response = await DELETE(deleteRequest())

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ details: { reason: 'reauth' } })
    expect(mocks.usersDeleteOne).not.toHaveBeenCalled()
  })

  it('con una sesión reciente borra la cuenta', async () => {
    mocks.auth.mockResolvedValue(session(OWNER, 9 * 60 * 1000))

    const response = await DELETE(deleteRequest())

    expect(response.status).toBe(200)
    expect(mocks.apiKeyDeleteMany).toHaveBeenCalledWith({ businessId: BUSINESS_ID.toString() })
    expect(mocks.usersDeleteOne).toHaveBeenCalledWith({ _id: new ObjectId(OWNER) })
  })

  it('marca la cuenta en supresión antes de tocar nada: el acceso se corta sin borrar la identidad', async () => {
    // La fila del usuario es la identidad, no una vía de acceso: si se borra la
    // primera y el proceso muere al limpiar los hijos, no queda nadie que pueda
    // reintentar (401 para siempre) y los datos personales se quedan. La marca
    // corta el acceso igual de rápido y se puede terminar después.
    const response = await DELETE(deleteRequest())

    expect(response.status).toBe(200)
    expect(mocks.usersUpdateOne).toHaveBeenCalledWith(
      { _id: new ObjectId(OWNER), deletionStartedAt: { $exists: false } },
      { $set: { deletionStartedAt: expect.any(Date) } },
    )
    // Es la primera escritura: antes que cualquier borrado.
    const firstDelete = Math.min(
      ...[
        mocks.apiKeyDeleteMany,
        mocks.lockDeleteMany,
        mocks.shiftDeleteMany,
        mocks.employeeDeleteMany,
        mocks.businessDeleteOne,
        mocks.accountsDeleteMany,
        mocks.sessionsDeleteMany,
        mocks.usersDeleteOne,
      ].map((remove) => remove.mock.invocationCallOrder[0]),
    )
    expect(mocks.usersUpdateOne.mock.invocationCallOrder[0]).toBeLessThan(firstDelete)
  })

  it('borra la fila del usuario la última, cuando ya no queda nada colgando', async () => {
    await DELETE(deleteRequest())

    const lastDependentDelete = Math.max(
      ...[
        mocks.apiKeyDeleteMany,
        mocks.lockDeleteMany,
        mocks.shiftDeleteMany,
        mocks.employeeDeleteMany,
        mocks.businessDeleteOne,
        mocks.accountsDeleteMany,
        mocks.sessionsDeleteMany,
      ].map((remove) => remove.mock.invocationCallOrder[0]),
    )
    expect(mocks.usersDeleteOne.mock.invocationCallOrder[0]).toBeGreaterThan(lastDependentDelete)
  })

  it('responde 403 a quien no es el dueño del negocio, sin decir si existe', async () => {
    // La búsqueda devuelve un negocio de otra persona: la guarda de propiedad
    // tiene que cortar antes de tocar nada.
    mocks.auth.mockResolvedValue(session(INTRUDER))
    findOneReturns(storedBusiness({ ownerId: OWNER }))

    const response = await DELETE(deleteRequest())

    expect(response.status).toBe(403)
    const body = await response.json()
    expect(body.error).not.toMatch(/Bar Pepe/)
    expect(mocks.apiKeyDeleteMany).not.toHaveBeenCalled()
    expect(mocks.lockDeleteMany).not.toHaveBeenCalled()
    expect(mocks.shiftDeleteMany).not.toHaveBeenCalled()
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
    expect(mocks.businessDeleteOne).not.toHaveBeenCalled()
    expect(mocks.usersDeleteOne).not.toHaveBeenCalled()
    expect(mocks.usersUpdateOne).not.toHaveBeenCalled()
  })

  it('responde 400 con el nombre equivocado y no borra nada', async () => {
    const response = await DELETE(deleteRequest({ confirmName: 'Bar' }))

    expect(response.status).toBe(400)
    expect(mocks.apiKeyDeleteMany).not.toHaveBeenCalled()
    expect(mocks.shiftDeleteMany).not.toHaveBeenCalled()
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
    expect(mocks.businessDeleteOne).not.toHaveBeenCalled()
    expect(mocks.usersDeleteOne).not.toHaveBeenCalled()
    // Tampoco se marca: una confirmación fallida no corta el acceso de nadie.
    expect(mocks.usersUpdateOne).not.toHaveBeenCalled()
  })

  it('responde 400 cuando el cuerpo no trae nombre', async () => {
    const response = await DELETE(deleteRequest({}))

    expect(response.status).toBe(400)
    expect(mocks.businessDeleteOne).not.toHaveBeenCalled()
  })

  it('sin negocio ni businessId termina la supresión: borra accesos e identidad y contesta ceros', async () => {
    // Cuenta sin negocio por dueño y sin `users.businessId`, sin depender del
    // marcador de alta: no hay fila de negocio que borrar y lo único que queda
    // es cerrar accesos e identidad.
    findOneReturns(null)
    mocks.usersFindOne.mockResolvedValue(null)

    const response = await DELETE(deleteRequest({}))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { employees: 0, shifts: 0, apiKeys: 0 },
    })
    expect(mocks.usersUpdateOne).toHaveBeenCalled()
    expect(mocks.accountsDeleteMany).toHaveBeenCalledWith({ userId: new ObjectId(OWNER) })
    expect(mocks.sessionsDeleteMany).toHaveBeenCalledWith({ userId: new ObjectId(OWNER) })
    expect(mocks.usersDeleteOne).toHaveBeenCalledWith({ _id: new ObjectId(OWNER) })
    expect(mocks.shiftDeleteMany).not.toHaveBeenCalled()
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
    expect(mocks.businessDeleteOne).not.toHaveBeenCalled()
  })

  it('termina la supresión de un alta que nunca llegó a crear un negocio', async () => {
    findOneReturns(null)
    mocks.usersFindOne.mockResolvedValue({ onboardingWithoutBusiness: true })
    const response = await DELETE(deleteRequest({}))
    expect(await response.json()).toMatchObject({ success: true })
    const [guard] = mocks.usersUpdateOne.mock.calls[0]
    expect(guard.businessId).toEqual({ $in: [null, ''] })
    expect(mocks.accountsDeleteMany).toHaveBeenCalledWith({ userId: new ObjectId(OWNER) })
    expect(mocks.usersDeleteOne).toHaveBeenCalledWith({ _id: new ObjectId(OWNER) })
    expect(mocks.businessDeleteOne).not.toHaveBeenCalled()
  })

  it.each([
    ['ausente', {}],
    ['null', { businessId: null }],
    ['cadena vacía', { businessId: '' }],
  ])('trata businessId %s como sin puntero: marca, borra accesos e identidad y responde 200', async (_label, accountRow) => {
    findOneReturns(null)
    mocks.usersFindOne.mockResolvedValue(accountRow)

    const response = await DELETE(deleteRequest({}))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { employees: 0, shifts: 0, apiKeys: 0 },
    })
    const [filter] = mocks.usersUpdateOne.mock.calls[0]
    expect(filter.businessId).toEqual({ $in: [null, ''] })
    expect(mocks.accountsDeleteMany).toHaveBeenCalledWith({ userId: new ObjectId(OWNER) })
    expect(mocks.sessionsDeleteMany).toHaveBeenCalledWith({ userId: new ObjectId(OWNER) })
    expect(mocks.usersDeleteOne).toHaveBeenCalledWith({ _id: new ObjectId(OWNER) })
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
    expect(mocks.apiKeyDeleteMany).not.toHaveBeenCalled()
  })

  it('con el negocio borrado a mano y sin businessId anotado termina la supresión', async () => {
    // El negocio se borró a mano, o un intento anterior se quedó a medias entre
    // el negocio y la cuenta, y la cuenta no guarda su identificador. Sin
    // negocio que seguir, se cierran accesos e identidad sin exigir el marcador.
    findOneReturns(null)

    const response = await DELETE(deleteRequest({}))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { employees: 0, shifts: 0, apiKeys: 0 },
    })
    expect(mocks.businessDeleteOne).not.toHaveBeenCalled()
    expect(mocks.apiKeyDeleteMany).not.toHaveBeenCalled()
    expect(mocks.shiftDeleteMany).not.toHaveBeenCalled()
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
    expect(mocks.accountsDeleteMany).toHaveBeenCalledWith({ userId: new ObjectId(OWNER) })
    expect(mocks.sessionsDeleteMany).toHaveBeenCalledWith({ userId: new ObjectId(OWNER) })
    expect(mocks.usersDeleteOne).toHaveBeenCalledWith({ _id: new ObjectId(OWNER) })
  })

  it('sin negocio usa el businessId de la cuenta y borra lo que cuelga de él', async () => {
    // El negocio ya no está, pero empleados, turnos, candados y claves siguen
    // apuntando a su identificador: la copia en `users.businessId` es lo único
    // que permite alcanzarlos.
    findOneReturns(null)
    mocks.usersFindOne.mockResolvedValue({ businessId: OTHER_BUSINESS_ID })
    // Primer barrido: dos claves. El segundo, al final, ya no encuentra ninguna.
    mocks.apiKeyDeleteMany.mockResolvedValueOnce({ deletedCount: 2 }).mockResolvedValue({ deletedCount: 0 })
    mocks.shiftDeleteMany.mockResolvedValue({ deletedCount: 9 })
    mocks.employeeDeleteMany.mockResolvedValueOnce({ deletedCount: 3 }).mockResolvedValue({ deletedCount: 0 })

    const response = await DELETE(deleteRequest({}))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { employees: 3, shifts: 9, apiKeys: 2 },
    })
    expect(mocks.apiKeyDeleteMany).toHaveBeenCalledWith({ businessId: OTHER_BUSINESS_ID })
    expect(mocks.lockDeleteMany).toHaveBeenCalledWith({
      key: new RegExp(`^${OTHER_BUSINESS_ID}:`),
    })
    expect(mocks.shiftDeleteMany).toHaveBeenCalledWith({ businessId: OTHER_BUSINESS_ID })
    expect(mocks.employeeDeleteMany).toHaveBeenCalledWith({ businessId: OTHER_BUSINESS_ID })
    // El negocio no existe: no hay documento que borrar.
    expect(mocks.businessDeleteOne).not.toHaveBeenCalled()
    expect(mocks.usersDeleteOne).toHaveBeenCalledWith({ _id: new ObjectId(OWNER) })
  })

  it('en el camino huérfano no sigue un businessId que es de otra cuenta', async () => {
    // Sin negocio propio, la ruta cae en `users.businessId`. Ese identificador
    // puede apuntar al negocio de otra persona: sin comprobar de quién es, el
    // borrado se llevaría datos ajenos.
    mocks.businessFindOne
      .mockReturnValueOnce({ lean: async () => null })
      .mockReturnValueOnce({
        lean: async () => ({ _id: new ObjectId(OTHER_BUSINESS_ID), ownerId: INTRUDER }),
      })
    mocks.usersFindOne.mockResolvedValue({ businessId: OTHER_BUSINESS_ID })
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})

    let status = 0
    let messages = ''
    try {
      const response = await DELETE(deleteRequest({}))
      status = response.status
      messages = warned.mock.calls.map((call) => String(call[0])).join('\n')
    } finally {
      warned.mockRestore()
    }

    // La cuenta se cierra (marca) pero la supresión queda pendiente de
    // revisión: ni ceros ni datos ajenos.
    expect(status).toBe(409)
    // La marca sí se escribe: el acceso queda cortado igual.
    expect(mocks.usersUpdateOne).toHaveBeenCalled()
    expect(mocks.apiKeyDeleteMany).not.toHaveBeenCalled()
    expect(mocks.lockDeleteMany).not.toHaveBeenCalled()
    expect(mocks.shiftDeleteMany).not.toHaveBeenCalled()
    expect(mocks.employeeDeleteMany).not.toHaveBeenCalled()
    expect(mocks.businessDeleteOne).not.toHaveBeenCalled()
    expect(mocks.usersDeleteOne).not.toHaveBeenCalled()
    expect(mocks.accountsDeleteMany).not.toHaveBeenCalled()
    expect(mocks.sessionsDeleteMany).not.toHaveBeenCalled()
    // El aviso deja los dos identificadores.
    expect(messages).toContain(OWNER)
    expect(messages).toContain(OTHER_BUSINESS_ID)
  })

  it('dos llamadas seguidas no revientan: la segunda termina limpia y contesta ceros', async () => {
    // Doble clic: la primera borra el negocio y la cuenta; la segunda encuentra
    // una cuenta sin negocio ni `businessId` anotado y cierra accesos e
    // identidad, idempotente, con ceros.
    mocks.businessFindOne
      .mockReturnValueOnce({ lean: async () => storedBusiness() })
      .mockReturnValue({ lean: async () => null })
    mocks.employeeDeleteMany.mockResolvedValueOnce({ deletedCount: 4 }).mockResolvedValue({ deletedCount: 0 })
    mocks.shiftDeleteMany.mockResolvedValueOnce({ deletedCount: 27 }).mockResolvedValue({ deletedCount: 0 })
    mocks.apiKeyDeleteMany.mockResolvedValueOnce({ deletedCount: 2 }).mockResolvedValue({ deletedCount: 0 })

    const first = await DELETE(deleteRequest())
    const second = await DELETE(deleteRequest())

    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ success: true, data: { employees: 4, shifts: 27, apiKeys: 2 } })
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ success: true, data: { employees: 0, shifts: 0, apiKeys: 0 } })
    expect(mocks.usersDeleteOne).toHaveBeenCalledTimes(2)
    expect(mocks.accountsDeleteMany).toHaveBeenCalledTimes(2)
  })

  it('barre empleados otra vez al final: el alta que se cuela durante el borrado también cae y se cuenta', async () => {
    // Un `POST /api/employees` ya autorizado crea una ficha entre el primer
    // barrido y el borrado de la identidad. El segundo barrido tiene que
    // alcanzarla y sumarla a lo borrado.
    mocks.apiKeyDeleteMany.mockResolvedValue({ deletedCount: 0 })
    mocks.shiftDeleteMany.mockResolvedValue({ deletedCount: 0 })
    mocks.employeeDeleteMany
      .mockResolvedValueOnce({ deletedCount: 2 })
      .mockResolvedValueOnce({ deletedCount: 1 })

    const response = await DELETE(deleteRequest())

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { employees: 3, shifts: 0, apiKeys: 0 },
    })
    expect(mocks.employeeDeleteMany).toHaveBeenCalledTimes(2)
    expect(mocks.employeeDeleteMany.mock.calls[1][0]).toEqual({ businessId: BUSINESS_ID.toString() })
    expect(mocks.employeeDeleteMany.mock.invocationCallOrder[1]).toBeGreaterThan(
      mocks.businessDeleteOne.mock.invocationCallOrder[0],
    )
    expect(mocks.employeeDeleteMany.mock.invocationCallOrder[1]).toBeLessThan(
      mocks.usersDeleteOne.mock.invocationCallOrder[0],
    )
  })

  it('barre otra vez al final: la clave que se cuela tras el primer barrido también cae', async () => {
    // Secuencia que señaló el gate: un `POST /api/api-keys` ya autorizado entra
    // entre el primer barrido y el borrado de la cuenta. Si la limpieza se
    // quedara en el primer barrido, esa clave sigue viva y su negocio ya no
    // tiene dueño.
    mocks.apiKeyDeleteMany.mockResolvedValueOnce({ deletedCount: 2 }).mockResolvedValueOnce({ deletedCount: 1 })
    mocks.employeeDeleteMany.mockResolvedValue({ deletedCount: 0 })
    mocks.shiftDeleteMany.mockResolvedValue({ deletedCount: 0 })

    const response = await DELETE(deleteRequest())

    expect(await response.json()).toEqual({
      success: true,
      data: { employees: 0, shifts: 0, apiKeys: 3 },
    })

    // Dos barridos, el mismo filtro, y el segundo antes de borrar la identidad:
    // si ese barrido falla, la fila marcada sigue ahí y hay algo que reintentar.
    expect(mocks.apiKeyDeleteMany).toHaveBeenCalledTimes(2)
    expect(mocks.apiKeyDeleteMany.mock.calls[1][0]).toEqual({ businessId: BUSINESS_ID.toString() })
    expect(mocks.apiKeyDeleteMany.mock.invocationCallOrder[1]).toBeLessThan(
      mocks.usersDeleteOne.mock.invocationCallOrder[0],
    )
    expect(mocks.lockDeleteMany).toHaveBeenCalledTimes(2)
    expect(mocks.lockDeleteMany.mock.invocationCallOrder[1]).toBeLessThan(
      mocks.usersDeleteOne.mock.invocationCallOrder[0],
    )
  })

  it('borra solo lo del negocio del dueño, en orden, y devuelve los conteos', async () => {
    mocks.employeeDeleteMany.mockResolvedValueOnce({ deletedCount: 4 }).mockResolvedValue({ deletedCount: 0 })
    mocks.shiftDeleteMany.mockResolvedValue({ deletedCount: 27 })
    // Primer barrido: dos claves. El segundo, al final, ya no encuentra ninguna.
    mocks.apiKeyDeleteMany.mockResolvedValueOnce({ deletedCount: 2 }).mockResolvedValue({ deletedCount: 0 })

    // Acepta espacios alrededor del nombre, nada más.
    const response = await DELETE(deleteRequest({ confirmName: `  ${BUSINESS_NAME}  ` }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { employees: 4, shifts: 27, apiKeys: 2 },
    })

    expect(mocks.apiKeyDeleteMany).toHaveBeenCalledWith({ businessId: BUSINESS_ID.toString() })
    // Dos barridos, el de antes de cortar el acceso y el de después de borrar la
    // cuenta: los dos, con el mismo prefijo del negocio del dueño.
    expect(mocks.lockDeleteMany).toHaveBeenCalledTimes(2)
    expect(mocks.shiftDeleteMany).toHaveBeenCalledWith({ businessId: BUSINESS_ID.toString() })
    expect(mocks.employeeDeleteMany).toHaveBeenCalledWith({ businessId: BUSINESS_ID.toString() })
    expect(mocks.businessDeleteOne).toHaveBeenCalledWith({ _id: BUSINESS_ID, ownerId: OWNER })

    // Nunca se toca el otro negocio.
    for (const call of [
      mocks.apiKeyDeleteMany.mock.calls[0][0] as Filter<unknown>,
      mocks.shiftDeleteMany.mock.calls[0][0] as Filter<unknown>,
      mocks.employeeDeleteMany.mock.calls[0][0] as Filter<unknown>,
    ]) {
      expect(call).not.toMatchObject({ businessId: OTHER_BUSINESS_ID })
    }

    const order = [
      mocks.usersUpdateOne,
      mocks.apiKeyDeleteMany,
      mocks.lockDeleteMany,
      mocks.shiftDeleteMany,
      mocks.employeeDeleteMany,
      mocks.businessDeleteOne,
      mocks.usersDeleteOne,
    ].map((remove) => remove.mock.invocationCallOrder[0])
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('corta el acceso primero, barre las vías de acceso y borra la identidad al final', async () => {
    await DELETE(deleteRequest())

    const userId = new ObjectId(OWNER)
    expect(mocks.accountsDeleteMany).toHaveBeenCalledWith({ userId })
    expect(mocks.sessionsDeleteMany).toHaveBeenCalledWith({ userId })
    expect(mocks.usersDeleteOne).toHaveBeenCalledWith({ _id: userId })

    // Primero la marca: con ella la sesión y las claves ya no valen, sin
    // depender de que el resto del borrado llegue al final.
    expect(mocks.usersUpdateOne.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.apiKeyDeleteMany.mock.invocationCallOrder[0],
    )
    // Las claves y los candados siguen cayendo antes de borrar la identidad: si
    // el proceso muere justo después, ninguna clave abre un negocio sin dueño.
    expect(mocks.apiKeyDeleteMany.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.usersDeleteOne.mock.invocationCallOrder[0],
    )
    expect(mocks.lockDeleteMany.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.usersDeleteOne.mock.invocationCallOrder[0],
    )
    // Y la identidad cae la última de todas: después del segundo barrido.
    expect(mocks.usersDeleteOne.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.apiKeyDeleteMany.mock.invocationCallOrder[1],
    )
    expect(mocks.usersDeleteOne.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.lockDeleteMany.mock.invocationCallOrder[1],
    )
    expect(mocks.usersDeleteOne.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.accountsDeleteMany.mock.invocationCallOrder[0],
    )
    expect(mocks.usersDeleteOne.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.sessionsDeleteMany.mock.invocationCallOrder[0],
    )
    expect(mocks.usersDeleteOne.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.shiftDeleteMany.mock.invocationCallOrder[0],
    )
    expect(mocks.usersDeleteOne.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.employeeDeleteMany.mock.invocationCallOrder[0],
    )
    expect(mocks.usersDeleteOne.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.businessDeleteOne.mock.invocationCallOrder[0],
    )
  })

  it('sigue siendo reintentable: con sesión que aún resuelve, la segunda llamada no falla', async () => {
    // Modela el reintento de una llamada que ya había pasado la autorización: la
    // cuenta se fue en el primer intento, así que no queda nada que borrar y la
    // respuesta son ceros, no un error.
    mocks.businessFindOne
      .mockReturnValueOnce({ lean: async () => storedBusiness() })
      .mockReturnValue({ lean: async () => null })
    mocks.usersFindOne.mockResolvedValue({ businessId: OTHER_BUSINESS_ID })
    mocks.apiKeyDeleteMany.mockResolvedValueOnce({ deletedCount: 1 }).mockResolvedValue({ deletedCount: 0 })
    mocks.shiftDeleteMany.mockResolvedValueOnce({ deletedCount: 3 }).mockResolvedValue({ deletedCount: 0 })
    mocks.employeeDeleteMany.mockResolvedValueOnce({ deletedCount: 2 }).mockResolvedValue({ deletedCount: 0 })

    const first = await DELETE(deleteRequest())
    const second = await DELETE(deleteRequest())

    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ success: true, data: { employees: 2, shifts: 3, apiKeys: 1 } })
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ success: true, data: { employees: 0, shifts: 0, apiKeys: 0 } })
    expect(mocks.usersDeleteOne).toHaveBeenCalledTimes(2)
    expect(mocks.employeeDeleteMany).toHaveBeenCalledTimes(4)
  })
})

describe('GET /api/account', () => {
  it('responde 401 sin sesión', async () => {
    mocks.auth.mockResolvedValue(null)

    expect((await GET()).status).toBe(401)
  })

  it('devuelve el nombre y los números reales del negocio del dueño', async () => {
    mocks.employeeCount.mockResolvedValue(4)
    mocks.shiftCount.mockResolvedValue(27)

    const response = await GET()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { name: BUSINESS_NAME, employees: 4, shifts: 27 },
    })
    expect(mocks.employeeCount).toHaveBeenCalledWith({ businessId: BUSINESS_ID.toString() })
    expect(mocks.shiftCount).toHaveBeenCalledWith({ businessId: BUSINESS_ID.toString() })
  })

  it('con sesión válida y sin negocio responde 200 con orphan, no 404', async () => {
    // Cuenta huérfana: el negocio ya no está y solo queda cerrar la cuenta.
    // Un 404 aquí dejaba el diálogo en error y la cuenta imposible de terminar.
    findOneReturns(null)

    const response = await GET()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { orphan: true, name: null, employees: 0, shifts: 0 },
    })
    expect(mocks.employeeCount).not.toHaveBeenCalled()
    expect(mocks.shiftCount).not.toHaveBeenCalled()
  })

  it('distingue un alta sin negocio de una cuenta huérfana sin historial conocido', async () => {
    findOneReturns(null)
    mocks.usersFindOne.mockResolvedValue({ onboardingWithoutBusiness: true })

    const response = await GET()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { orphan: true, name: null, employees: 0, shifts: 0, onboardingWithoutBusiness: true },
    })
  })

  it('con la cuenta huérfana cuenta lo que de verdad cuelga del negocio que se anotó', async () => {
    // El `DELETE` sí borra los hijos que apuntan a `users.businessId`: decir
    // cero empleados y cero turnos era mentir sobre lo que se destruye.
    findOneReturns(null)
    mocks.usersFindOne.mockResolvedValue({ businessId: OTHER_BUSINESS_ID })
    mocks.employeeCount.mockResolvedValue(2)
    mocks.shiftCount.mockResolvedValue(3)

    const response = await GET()

    expect(await response.json()).toEqual({
      success: true,
      data: { orphan: true, name: null, employees: 2, shifts: 3 },
    })
    expect(mocks.employeeCount).toHaveBeenCalledWith({ businessId: OTHER_BUSINESS_ID })
    expect(mocks.shiftCount).toHaveBeenCalledWith({ businessId: OTHER_BUSINESS_ID })
  })

  it('en la senda huérfana no cuenta el negocio de otra cuenta: ni sus números ni su nombre', async () => {
    // `users.businessId` es una copia y puede apuntar al negocio de otra
    // persona. Contar lo que cuelga de ahí sería devolverle a esta cuenta el
    // tamaño del equipo y la actividad de otra empresa, en la misma pantalla en
    // la que se va a borrar la cuenta. Si el negocio no consta como suyo, el
    // diálogo ve ceros y ningún nombre, y de la otra empresa no se dice nada.
    mocks.businessFindOne
      .mockReturnValueOnce({ lean: async () => null })
      .mockReturnValueOnce({
        lean: async () => ({ _id: new ObjectId(OTHER_BUSINESS_ID), ownerId: INTRUDER }),
      })
    mocks.usersFindOne.mockResolvedValue({ businessId: OTHER_BUSINESS_ID })
    mocks.employeeCount.mockResolvedValue(7)
    mocks.shiftCount.mockResolvedValue(42)

    const response = await GET()
    const body = await response.text()

    expect(response.status).toBe(200)
    expect(JSON.parse(body)).toEqual({
      success: true,
      data: { orphan: true, name: null, employees: 0, shifts: 0 },
    })
    // No se ha contado nada del negocio ajeno…
    expect(mocks.employeeCount).not.toHaveBeenCalled()
    expect(mocks.shiftCount).not.toHaveBeenCalled()
    // …y la respuesta no lo menciona: ni su identificador ni su nombre.
    expect(body).not.toContain(OTHER_BUSINESS_ID)
    expect(body).not.toContain(INTRUDER)
  })
})
