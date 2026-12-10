import { z } from 'zod'
import { SHIFT_TYPES, canonicalEmployeeId, isValidTimeRange } from './validation'

const objectId = z.string().regex(/^[a-f\d]{24}$/i)

export const ShiftListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  // El id se guarda en minusculas. Sin canonicalizar, un filtro con la grafia en
  // mayusculas devuelve cero filas aunque el empleado tenga turnos.
  employee_id: objectId.transform(canonicalEmployeeId).optional(),
  type: z.enum([...SHIFT_TYPES, 'unavailable']).optional(),
  start: z.string().datetime({ offset: true }).optional(),
  end: z.string().datetime({ offset: true }).optional(),
}).refine(
  ({ start, end }) => !start || !end || isValidTimeRange(start, end),
  { message: 'End must be after start', path: ['end'] }
)

export type ShiftListQuery = z.infer<typeof ShiftListQuerySchema>

export function buildShiftListFilter(query: ShiftListQuery, businessId: string) {
  const filter: Record<string, unknown> = { businessId }

  if (query.employee_id) filter.employeeId = query.employee_id
  if (query.type) {
    // `unavailable` no existe en la base: es el grupo de todo lo que no es un
    // turno de trabajo, el unico que ve una clave delegada.
    filter.type = query.type === 'unavailable' ? { $ne: 'shift' } : query.type
  }
  if (query.start) filter.endTime = { $gt: new Date(query.start) }
  if (query.end) filter.startTime = { $lt: new Date(query.end) }

  return filter
}
