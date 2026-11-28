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

// El adaptador de NextAuth guarda `_id`, `userId` y company como ObjectId.
function accountId(id: string) {
  return ObjectId.isValid(id) ? new ObjectId(id) : id
}

async function ownerBusiness(userId: string) {
  await connectDB()
  return Business.findOne({ ownerId: userId }).lean<OwnerBusiness>()
}

// Lo que el diálogo de Ajustes necesita antes de borrar: el nombre que hay que
// escribir y los números reales de lo que se va a perder.
export async function GET() {
  const session = await auth()
  if (!session?.user?.id) return apiError('Unauthorized', 401)

  const business = await ownerBusiness(session.user.id)
  if (!business) return apiError('Business not found', 404)

  const businessId = business._id.toString()
  const [employees, shifts] = await Promise.all([
    Employee.countDocuments({ businessId }),
    Shift.countDocuments({ businessId }),
  ])

  return apiSuccess({ name: business.name, employees, shifts })
}

export async function DELETE(request: NextRequest) {
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) return apiError('Unauthorized', 401)

  await connectDB()
  const business = await Business.findOne({ ownerId: userId }).lean<OwnerBusiness>()
  if (!business) return apiError('Business not found', 404)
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

  const businessId = business._id.toString()

  // Primero lo que cuelga del negocio, después el negocio y por último la cuenta
  // de acceso. Todos los filtros llevan `businessId`: ningún documento de otro
  // negocio entra en el borrado.
  const apiKeys = await ApiKey.deleteMany({ businessId })
  await SchedulingLock.deleteMany({ key: new RegExp(`^${escapeRegExp(businessId)}:`) })
  const shifts = await Shift.deleteMany({ businessId })
  const employees = await Employee.deleteMany({ businessId })
  await Business.deleteOne({ _id: business._id, ownerId: userId })

  const client = await clientPromise
  const db = client.db()
  const id = accountId(userId)
  await db.collection('accounts').deleteMany({ userId: id })
  await db.collection('sessions').deleteMany({ userId: id })
  await db.collection<{ _id: ObjectId | string }>('users').deleteOne({ _id: id })

  return apiSuccess({
    employees: employees.deletedCount,
    shifts: shifts.deletedCount,
    apiKeys: apiKeys.deletedCount,
  })
}
