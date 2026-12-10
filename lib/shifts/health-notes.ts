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
 * La categoria se sustituye por `unavailable` en **todo lo que no es un turno de
 * trabajo**: asi una baja, unas vacaciones o un permiso son indistinguibles
 * entre si. Si solo se renombrara `sick_leave`, el mapeo seria uno a uno y la
 * clave sabria igualmente quien esta de baja, que es el dato que la ley protege.
 * Ademas, `unavailable` no lo aceptan los esquemas de escritura
 * (CreateShiftSchema/UpdateShiftSchema), asi que el asistente no puede
 * devolverlo como si fuera un tipo real ni convertir la baja en otra categoria.
 * La sesion humana de la cuenta de negocio lo sigue viendo todo.
 */
export const DELEGATED_TYPE_FOR_HEALTH_LEAVE = 'unavailable'

/** El unico tipo que una clave delegada distingue: la persona trabaja. */
const WORKING_TYPE = 'shift'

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
  if (copy.type !== WORKING_TYPE) copy.type = DELEGATED_TYPE_FOR_HEALTH_LEAVE
  return copy
}

export function planningShifts(rows: object[]): Array<Record<string, unknown>> {
  return rows.map(planningShift)
}
