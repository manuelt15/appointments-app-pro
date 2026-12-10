/**
 * El registro de jornada se conserva cuatro años desde cada turno: es lo que exige
 * el art. 34.9 del Estatuto de los Trabajadores, que además lo deja a disposición de
 * la persona trabajadora y de la Inspección de Trabajo.
 *
 * El plazo no se mide sobre el turno, cuyas fechas se pueden corregir, sino sobre
 * la copia cerrada e inmutable que se guarda al terminar el turno (ver
 * `./shift-records.ts`). Cuando esa copia vence, se borra ella y el turno del que
 * salió: el turno puede desaparecer, el registro de jornada no se pierde antes de
 * tiempo.
 */
export const RETENTION_YEARS = 4

export function retentionCutoff(now: Date = new Date(), years: number = RETENTION_YEARS): Date {
  const cutoff = new Date(now)
  cutoff.setFullYear(cutoff.getFullYear() - years)
  return cutoff
}

// Se mira el final del turno, no el principio: un turno nocturno que acaba después
// del corte cuenta como dentro del plazo.
export function closedShiftFilter(now: Date = new Date()) {
  return { endTime: { $lt: now } }
}

/** La purga mira la hora de fin congelada en el registro cerrado, no la del turno. */
export function expiredRecordFilter(cutoff: Date) {
  return { endTime: { $lt: cutoff } }
}

// Solo se pueden purgar fichas que ya se anonimizaron al borrar al empleado. Una
// ficha viva nunca entra aquí, aunque no tenga turnos.
export function anonymizedEmployeeFilter() {
  return { anonymizedAt: { $ne: null } }
}
