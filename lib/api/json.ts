import type { NextRequest } from 'next/server'

/**
 * Lee el cuerpo JSON sin dejar que un cuerpo ilegible escape del handler.
 *
 * `request.json()` lanza cuando el cuerpo no es JSON (o está vacío), y ese
 * error salía como un 500: un fallo del cliente disfrazado de fallo del
 * servidor. Cada ruta decide el mensaje; aquí solo se separa "no se pudo leer"
 * de "se leyó y el esquema lo rechaza", porque el segundo caso ya tiene su 400.
 */
export async function readJson(
  request: NextRequest,
): Promise<{ ok: true; body: unknown } | { ok: false }> {
  try {
    return { ok: true, body: await request.json() }
  } catch {
    return { ok: false }
  }
}
