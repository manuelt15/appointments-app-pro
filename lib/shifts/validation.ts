import { z } from 'zod'

export const SHIFT_TYPES = [
  'shift',
  'vacation',
  'sick_leave',
  'time_off',
] as const

export function isValidTimeRange(startTime: string | Date, endTime: string | Date) {
  return new Date(endTime).getTime() > new Date(startTime).getTime()
}

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid employee ID')

/**
 * Mongo casts `_id` arguments to ObjectId and matches them case-insensitively,
 * but Shift.employeeId is a plain String: two spellings of the same id resolved
 * to the same employee while the overlap check and the scheduling lock treated
 * them as two different people. Everything stored or compared uses this
 * canonical lowercase form, taken from the resolved employee.
 */
export function canonicalEmployeeId(employeeId: string) {
  return employeeId.toLowerCase()
}

/**
 * The id also arrives from the URL (`/api/employees/[id]`). It gets the same
 * treatment as the body: checked before touching Mongo, so a malformed value
 * never reaches a query, and normalised so the lock key and the shift rows use
 * the canonical spelling instead of whatever the client sent.
 */
export const employeeIdParam = objectId.transform(canonicalEmployeeId)

const employeeIdField = employeeIdParam

// Una nota de turno es una línea de contexto ("cambio con Marta", "sin coche"),
// no un documento: 500 caracteres sobran para lo que se lee en el calendario y
// en el PDF. Sin tope, el campo era un vertedero de texto persistido.
const NOTES_MAX_LENGTH = 500

const shiftFields = {
  employeeId: employeeIdField,
  startTime: z.string().datetime({ offset: true }),
  endTime: z.string().datetime({ offset: true }),
  type: z.enum(SHIFT_TYPES),
  notes: z
    .string()
    .max(NOTES_MAX_LENGTH, `Notes cannot exceed ${NOTES_MAX_LENGTH} characters`)
    .optional()
    .nullable(),
}

export const CreateShiftSchema = z.object({
  ...shiftFields,
  type: shiftFields.type.default('shift'),
}).refine(
  ({ startTime, endTime }) => isValidTimeRange(startTime, endTime),
  { message: 'End time must be after start time', path: ['endTime'] }
)

// Motivo de una correccion: no forma parte del turno, se guarda junto a la
// version anterior en `corrections` para que se sepa por que se cambio.
const CORRECTION_REASON_MAX_LENGTH = 300

export const UpdateShiftSchema = z.object({
  employeeId: employeeIdField.optional(),
  startTime: shiftFields.startTime.optional(),
  endTime: shiftFields.endTime.optional(),
  type: shiftFields.type.optional(),
  notes: shiftFields.notes,
  reason: z
    .string()
    .trim()
    .max(CORRECTION_REASON_MAX_LENGTH, `Reason cannot exceed ${CORRECTION_REASON_MAX_LENGTH} characters`)
    .optional(),
}).refine(
  ({ startTime, endTime }) => !startTime || !endTime || isValidTimeRange(startTime, endTime),
  { message: 'End time must be after start time', path: ['endTime'] }
)
