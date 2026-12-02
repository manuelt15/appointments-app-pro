import { z } from 'zod'
import { isValidTimeRange } from './validation'

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid employee ID')

/**
 * Techo de la ventana que se puede consultar de una vez.
 *
 * La ruta ya exigía las dos fechas, pero nada impedía pedir un siglo: Mongo
 * devolvía el histórico entero del negocio en una sola respuesta. El único
 * consumidor es la herramienta `check_coverage` del servidor MCP, que pregunta
 * por un intervalo concreto (un día, una semana, un mes de planificación), así
 * que rechazar ventanas mayores no rompe ninguna pantalla y evita truncar en
 * silencio una respuesta que después se lee como "quién trabaja".
 */
export const MAX_COVERAGE_WINDOW_DAYS = 31
const MAX_COVERAGE_WINDOW_MS = MAX_COVERAGE_WINDOW_DAYS * 24 * 60 * 60 * 1000

export const CoverageQuerySchema = z.object({
  employee_id: objectId.optional(),
  start_time: z.string().datetime({ offset: true }),
  end_time: z.string().datetime({ offset: true }),
}).refine(
  ({ start_time, end_time }) => isValidTimeRange(start_time, end_time),
  { message: 'End time must be after start time', path: ['end_time'] }
).refine(
  ({ start_time, end_time }) =>
    new Date(end_time).getTime() - new Date(start_time).getTime() <= MAX_COVERAGE_WINDOW_MS,
  {
    message: `The interval cannot be longer than ${MAX_COVERAGE_WINDOW_DAYS} days`,
    path: ['end_time'],
  }
)

export type CoverageQuery = z.infer<typeof CoverageQuerySchema>

/** Shifts overlapping the window: who is scheduled while it lasts. */
export function buildCoverageFilter(query: CoverageQuery, businessId: string) {
  return {
    businessId,
    ...(query.employee_id && { employeeId: query.employee_id }),
    startTime: { $lt: new Date(query.end_time) },
    endTime: { $gt: new Date(query.start_time) },
  }
}
