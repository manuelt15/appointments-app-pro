/**
 * Las notas de un turno son texto libre y, en una baja, pueden llevar el
 * diagnóstico o el parte médico: datos de salud del art. 9 del RGPD. El historial
 * de correcciones guarda las notas anteriores, así que viaja con el mismo
 * problema. Una clave de API delegada existe para planificar (quién no está
 * disponible), no para leer ese detalle: recibe el turno sin `notes` y sin
 * `corrections`. La sesión humana de la cuenta de negocio lo sigue viendo todo.
 *
 * Se quitan las claves del objeto, no se ponen a `undefined`: el JSON que recibe
 * el asistente no debe llevar ni los campos.
 */
export function withoutHealthData<T extends object>(row: T): Omit<T, 'notes' | 'corrections'> {
  const copy = { ...row } as Record<string, unknown>
  delete copy.notes
  delete copy.corrections
  return copy as Omit<T, 'notes' | 'corrections'>
}

export function shiftsForApiKey<T extends object>(rows: T[]): Array<Omit<T, 'notes' | 'corrections'>> {
  return rows.map(withoutHealthData)
}
