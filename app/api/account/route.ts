import { NextRequest } from 'next/server'
import { z } from 'zod'
import { ObjectId } from 'mongodb'
import { auth } from '@/auth'
import { apiSuccess, apiError } from '@/lib/api/response'
import { connectDB, clientPromise } from '@/lib/mongodb/client'
import { Business } from '@/lib/mongodb/models/Business'
import { Employee } from '@/lib/mongodb/models/Employee'
import { Shift } from '@/lib/mongodb/models/Shift'
import { ApiKey } from '@/lib/mongodb/models/ApiKey'
import { SchedulingLock } from '@/lib/mongodb/models/SchedulingLock'
import { accountId, userBusinessId } from '@/lib/account/user-record'
import { matchesBusinessName } from '@/lib/account/confirmation'

interface OwnerBusiness {
  _id: { toString(): string }
  ownerId: string
  name: string
}

const ConfirmSchema = z.object({ confirmName: z.string() })

// El candado de planificación se guarda como `businessId:employeeId`, así que se
// borra por prefijo y nunca por un `businessId` que empiece igual.
function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// El adaptador de NextAuth guarda `_id`, `userId` y company como ObjectId; la
// conversión vive en lib/account/user-record.ts, junto al resto de lo que sabe
// de la colección `users`.

async function ownerBusiness(userId: string) {
  await connectDB()
  return Business.findOne({ ownerId: userId }).lean<OwnerBusiness>()
}

// El borrado es irreversible: con una sesión robada no basta con saber el
// nombre del negocio. Pasada esta ventana desde la autenticación, la ruta pide
// volver a entrar (`reauth`) y no toca nada.
const REAUTH_WINDOW_MS = 10 * 60 * 1000

function needsReauth(authAt: unknown) {
  // Un token sin sello de entrada (emitido antes de que existiera) no puede
  // demostrar su antigüedad: se trata como no reciente.
  return typeof authAt !== 'number' || Date.now() - authAt > REAUTH_WINDOW_MS
}

// Lo que el diálogo de Ajustes necesita antes de borrar: el nombre que hay que
// escribir y los números reales de lo que se va a perder.
export async function GET() {
  const session = await auth()
  if (!session?.user?.id) return apiError('Unauthorized', 401)

  const business = await ownerBusiness(session.user.id)
  // Sin negocio no hay 404: la cuenta puede estar huérfana (el negocio se borró
  // a mano o un borrado anterior murió a mitad) y lo único que queda es cerrar
  // la cuenta. El diálogo necesita saberlo para no pedir un nombre que ya no
  // existe. El caso normal no cambia.
  //
  // Los números se cuentan igual en los dos casos: el `DELETE` borra los
  // empleados y turnos que cuelgan del `businessId`, también cuando el
  // documento del negocio ya no está, así que decir ceros aquí sería mentir
  // sobre lo que se lleva por delante.
  const businessId = business ? business._id.toString() : await userBusinessId(session.user.id)
  if (!businessId) return apiSuccess({ orphan: true, name: null, employees: 0, shifts: 0 })

  const [employees, shifts] = await Promise.all([
    Employee.countDocuments({ businessId }),
    Shift.countDocuments({ businessId }),
  ])

  if (!business) return apiSuccess({ orphan: true, name: null, employees, shifts })
  return apiSuccess({ name: business.name, employees, shifts })
}

// La cuenta de acceso de NextAuth: `accounts`, `sessions` y `users`. Vivir aquí
// y no dentro de la rama del negocio es lo que hace la operación idempotente —
// se ejecuta siempre, aunque el negocio ya no exista— y es también el paso que
// corta el acceso: en cuanto desaparece el `users._id`, el callback `jwt` deja
// de dar sesión.
async function deleteAccountRecords(userId: string) {
  const client = await clientPromise
  const db = client.db()
  const id = accountId(userId)
  await db.collection('accounts').deleteMany({ userId: id })
  await db.collection('sessions').deleteMany({ userId: id })
  await db.collection<{ _id: ObjectId | string }>('users').deleteOne({ _id: id })
}

export async function DELETE(request: NextRequest) {
  const session = await auth()
  const userId = session?.user?.id
  // El 404 solo tiene sentido para quien no trae sesión válida; con sesión, la
  // única salida es terminar el borrado.
  if (!userId) return apiError('Unauthorized', 401)

  // Antes de tocar nada: el borrado exige haberse autenticado hace menos de
  // diez minutos. Es la guarda que una sesión robada no puede saltarse sabiendo
  // el nombre del negocio.
  if (needsReauth(session?.user?.authAt)) {
    return apiError('Session must be renewed to delete the account', 403, { reason: 'reauth' })
  }

  await connectDB()
  const business = await Business.findOne({ ownerId: userId }).lean<OwnerBusiness>()

  const counts = { employees: 0, shifts: 0, apiKeys: 0 }

  // Sin negocio no hay nombre que comparar: o se borró a mano, o un intento
  // anterior se quedó a medias entre el negocio y la cuenta. Pedir `confirmName`
  // aquí dejaría una cuenta viva y una sesión válida que ya no se puede borrar
  // desde ningún sitio, así que se permite la limpieza sin nombre. El nombre
  // sigue siendo obligatorio cuando hay negocio, que es cuando hay algo que
  // confirmar.
  let businessId: string | null = null

  if (business) {
    // Última guarda antes de un borrado irreversible: el negocio tiene que ser de
    // quien lo pide. A quien no lo es no se le dice si el negocio existe.
    if (business.ownerId !== userId) {
      return apiError('Only the business owner can delete the account', 403)
    }

    const body = await request.json().catch(() => null)
    const parsed = ConfirmSchema.safeParse(body)
    if (!parsed.success) return apiError('confirmName is required', 400)

    if (!matchesBusinessName(business.name, parsed.data.confirmName)) {
      return apiError('confirmName must match the business name exactly', 400)
    }

    businessId = business._id.toString()
  } else {
    // El documento del negocio ya no está. La cuenta guarda su identificador
    // (`users.businessId`, escrito al crear el negocio): sin él, empleados,
    // turnos, candados y claves se quedaban colgando y las claves seguían
    // autenticando.
    businessId = await userBusinessId(userId)
  }

  // Las claves de API y los candados son vías de acceso, no datos: se cierran
  // antes que la cuenta de acceso. Si el proceso muere justo después de borrar
  // la cuenta, una clave que siguiera viva abriría la puerta a un negocio que
  // ya no tiene dueño. Los dos filtros llevan `businessId`: ningún documento de
  // otro negocio entra en el borrado.
  let apiKeysDeleted = 0

  if (businessId) {
    const apiKeys = await ApiKey.deleteMany({ businessId })
    await SchedulingLock.deleteMany({ key: new RegExp(`^${escapeRegExp(businessId)}:`) })
    apiKeysDeleted = apiKeys.deletedCount
  }

  // Después la cuenta de acceso (`accounts`, `sessions` y `users`). Con la
  // comprobación de existencia del callback `jwt` (lib/auth/session-user.ts)
  // esto corta el acceso al instante, así que ninguna petición que aún no haya
  // pasado la autorización entra mientras se limpia. Si el proceso muere a
  // mitad queda basura sin dueño y sin acceso —el fallo barato—, nunca una
  // cuenta viva sin datos ni una clave viva sin cuenta.
  await deleteAccountRecords(userId)

  if (businessId) {
    const shifts = await Shift.deleteMany({ businessId })
    const employees = await Employee.deleteMany({ businessId })
    if (business) await Business.deleteOne({ _id: business._id, ownerId: userId })

    counts.employees = employees.deletedCount
    counts.shifts = shifts.deletedCount
    counts.apiKeys = apiKeysDeleted

    // Y se barre otra vez al final. Entre el primer barrido y el borrado de la
    // cuenta cabe un `POST /api/api-keys` ya autorizado: si la limpieza se
    // quedara arriba, esa clave sobrevive a su dueño. El segundo barrido la
    // alcanza aunque el proceso muera justo detrás.
    const lateKeys = await ApiKey.deleteMany({ businessId })
    await SchedulingLock.deleteMany({ key: new RegExp(`^${escapeRegExp(businessId)}:`) })
    counts.apiKeys += lateKeys.deletedCount
  }

  // Repetir la llamada con una sesión que aún resuelva deja estos mismos ceros
  // sin error: el segundo intento ya no encuentra negocio ni hijos.
  return apiSuccess(counts)
}
