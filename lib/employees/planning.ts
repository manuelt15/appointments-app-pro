/**
 * Proyeccion de planificacion para una clave de API delegada.
 *
 * La clave del servidor MCP existe para planificar turnos y para que el
 * asistente sepa quien trabaja y cuando. La ficha del empleado lleva datos
 * personales que esa tarea no necesita (correo, telefono, cumpleanos y fecha de
 * alta) y que el asistente reenviaria tal cual. Se devuelve solo lo que la
 * planificacion usa: identificador, nombre, color e indicador de activo.
 *
 * Se construye por lista blanca y se quitan las claves del objeto, no se ponen
 * a `undefined`: el JSON que recibe el asistente no debe llevar ni los campos.
 * La sesion humana de la cuenta de negocio sigue viendo la ficha completa.
 */
const PLANNING_EMPLOYEE_FIELDS = ['_id', 'fullName', 'color', 'isActive'] as const

function toPlain(row: object): Record<string, unknown> {
  const withToObject = row as { toObject?: () => Record<string, unknown> }
  return typeof withToObject.toObject === 'function' ? withToObject.toObject() : { ...row }
}

export function planningEmployee(row: object): Record<string, unknown> {
  const copy = toPlain(row)
  const planned: Record<string, unknown> = {}
  for (const field of PLANNING_EMPLOYEE_FIELDS) {
    if (field in copy) planned[field] = copy[field]
  }
  return planned
}

export function planningEmployees(rows: object[]): Array<Record<string, unknown>> {
  return rows.map(planningEmployee)
}
