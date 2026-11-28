/**
 * La regla de confirmación que comparten la ruta y el diálogo: el nombre escrito
 * tiene que coincidir exactamente con el del negocio una vez recortados los
 * espacios del principio y del final. No se normaliza nada más: las mayúsculas
 * y las tildes cuentan.
 */
export function matchesBusinessName(businessName: string, typed: string): boolean {
  const expected = businessName.trim()
  return expected.length > 0 && typed.trim() === expected
}
