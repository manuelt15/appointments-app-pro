/**
 * Proyeccion unica de planificacion para una clave de API delegada.
 *
 * Una clave delegada existe para planificar (quien trabaja y cuando), no para
 * leer el detalle clinico. Las notas de un turno son texto libre y, en una baja,
 * llevan el diagnostico o el parte medico: dato de salud del art. 9 del RGPD. El
 * historial de correcciones guarda las notas anteriores, asi que viaja con el
 * mismo problema. Y la propia categoria `sick_leave` ya dice que alguien esta de
 * baja: es dato de salud aunque no haya ni una letra de texto.
 *
 * Las cuatro respuestas delegadas (listado, detalle, alta y correccion) pasan
 * por aqui: un solo criterio, y una ruta nueva que lo olvide se ve en el test,
 * no en produccion. Se quitan las claves del objeto, no se ponen a `undefined`:
 * el JSON que recibe el asistente no debe llevar ni los campos.
 *
 * La categoria medica se sustituye por `unavailable`, una etiqueta que los
 * esquemas de escritura (CreateShiftSchema/UpdateShiftSchema) no aceptan, asi
 * que el asistente no puede devolverla como si fuera un tipo real ni convertir
 * la baja en otra categoria. La sesion humana de la cuenta de negocio lo sigue
 * viendo todo.
 */
export const DELEGATED_TYPE_FOR_HEALTH_LEAVE = 'unavailable'

/** El tipo real que no sale nunca por una clave delegada. */
const HEALTH_LEAVE_TYPE = 'sick_leave'

function toPlain(row: object): Record<string, unknown> {
  // Un documento de Mongoose (la respuesta del PUT/POST sale asi) hay que
  // abrirlo antes de copiarlo: esparcirlo tal cual arrastraria sus campos
  // internos al JSON.
  const withToObject = row as { toObject?: () => Record<string, unknown> }
  return typeof withToObject.toObject === 'function' ? withToObject.toObject() : { ...row }
}

export function planningShift(row: object): Record<string, unknown> {
  const copy = toPlain(row)
  delete copy.notes
  delete copy.corrections
  if (copy.type === HEALTH_LEAVE_TYPE) copy.type = DELEGATED_TYPE_FOR_HEALTH_LEAVE
  return copy
}

export function planningShifts(rows: object[]): Array<Record<string, unknown>> {
  return rows.map(planningShift)
}
