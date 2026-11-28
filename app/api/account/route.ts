import { NextRequest } from 'next/server'
import { z } from 'zod'
import { ObjectId } from 'mongodb'
import { auth } from '@/auth'
import { apiSuccess, apiError } from '@/lib/api/response'
import { connectDB } from '@/lib/mongodb/client'
import { Business } from '@/lib/mongodb/models/Business'
import { Employee } from '@/lib/mongodb/models/Employee'
import { Shift } from '@/lib/mongodb/models/Shift'
import { userBusinessId } from '@/lib/account/user-record'
import { markDeletionStarted, purgeAccountRecords, businessClaim, PENDING_DELETIONS_QUERY } from '@/lib/account/deletion'
import { matchesBusinessName } from '@/lib/account/confirmation'

interface OwnerBusiness {
  _id: ObjectId
  ownerId: string
  name: string
}

const ConfirmSchema = z.object({ confirmName: z.string() })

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
  const businessId = business ? business._id.toString() : await userBusinessId(session.user.id)
  if (!businessId) return apiSuccess({ orphan: true, name: null, employees: 0, shifts: 0 })

  // En la senda huérfana el identificador sale de `users.businessId`, una copia
  // que puede apuntar al negocio de otra cuenta. Contar lo que cuelga de ahí
  // sería devolverle a esta cuenta el número de empleados y turnos de otra
  // empresa. Solo se cuenta si el negocio consta como del dueño o ya no existe
  // (la huérfana legítima, cuyos hijos sí se lleva el `DELETE`: decir ceros ahí
  // sería mentir sobre lo que se destruye); del negocio ajeno no se dice nada,
  // ni sus números ni su nombre.
  if (!business) {
    const claim = await businessClaim(session.user.id, businessId)
    if (claim.status === 'foreign') {
      return apiSuccess({ orphan: true, name: null, employees: 0, shifts: 0 })
    }
  }

  const [employees, shifts] = await Promise.all([
    Employee.countDocuments({ businessId }),
    Shift.countDocuments({ businessId }),
  ])

  if (!business) return apiSuccess({ orphan: true, name: null, employees, shifts })
  return apiSuccess({ name: business.name, employees, shifts })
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

  // Primero se corta el acceso, sin borrar la identidad: la marca hace que la
  // sesión (`lib/auth/session-user.ts`) y las claves de API traten la cuenta
  // como inexistente. Si el borrado muere a mitad, la marca sigue ahí y la
  // limpieza pendiente (`app/api/cron/retention`) puede terminarlo; antes, al
  // borrar `users` el primero, una muerte a mitad dejaba datos personales que
  // nadie podía reclamar ni reintentar, porque toda petición daba 401.
  await markDeletionStarted(userId)

  if (!businessId) {
    // Sin `businessId` no hay forma de saber qué cuelga de esta cuenta: puede
    // ser una cuenta antigua cuyos datos (empleados, turnos, claves, negocio)
    // siguen en la base sin nada que los relacione. Un 200 con ceros sería una
    // mentira sobre datos personales, así que se declara pendiente de revisión.
    // La marca ya está escrita: el acceso está cortado igual.
    return apiError('Account deletion is pending review', 409, { reason: 'deletion-pending' })
  }

  // En este camino el identificador sale de `users.businessId`, una copia que
  // puede apuntar al negocio de otra cuenta. Antes de borrar nada con él se
  // comprueba de quién es: si no consta como del dueño, no se toca ni una fila
  // y la cuenta queda marcada, pendiente de revisión.
  const claim = business ? { status: 'owned' as const } : await businessClaim(userId, businessId)
  if (claim.status === 'foreign') {
    console.warn(
      `[account-deletion] ${userId}: no se toca el negocio ${businessId}, que es de la cuenta ${claim.ownerId}; la cuenta sigue marcada, pendiente de revisión. Pendientes: ${PENDING_DELETIONS_QUERY}`,
    )
    return apiError('Account deletion is pending review', 409, { reason: 'deletion-pending' })
  }

  // Claves y candados primero (vías de acceso), después turnos, empleados y
  // negocio, y la identidad la última. El segundo barrido de claves alcanza una
  // que se colara en un `POST /api/api-keys` ya autorizado mientras se limpiaba.
  const counts = await purgeAccountRecords({
    userId,
    businessId,
    businessObjectId: business?._id,
  })

  return apiSuccess(counts)
}
