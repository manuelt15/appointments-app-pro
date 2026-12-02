import { resolve4, resolve6, resolveMx } from 'node:dns/promises'

// Sin proveedor de correo no se puede comprobar que un buzon existe: eso exige
// enviar un mensaje con un token. Lo que si se puede comprobar es que el dominio
// pueda recibir correo, que filtra las direcciones inventadas y las erratas de
// tecleo, que son la mayoria de las altas con un correo que no es de nadie.
//
// La comprobacion es deliberadamente permisiva: basta con que el dominio exista
// y tenga por donde recibir. Un dominio con solo registro A recibe correo en
// muchos proveedores pequenos, y rechazarlo dejaria fuera a gente legitima.

const CACHE_TTL_MS = 60 * 60 * 1000
const cache = new Map<string, { vale: boolean; caduca: number }>()

/** true si el dominio existe y declara MX o al menos una direccion. */
export async function domainCanReceiveMail(email: string): Promise<boolean> {
  const dominio = email.slice(email.lastIndexOf('@') + 1).toLowerCase()
  if (!dominio) return false

  const guardado = cache.get(dominio)
  if (guardado && guardado.caduca > Date.now()) return guardado.vale

  const vale = await consultar(dominio)
  cache.set(dominio, { vale, caduca: Date.now() + CACHE_TTL_MS })
  return vale
}

async function consultar(dominio: string): Promise<boolean> {
  try {
    const mx = await resolveMx(dominio)
    if (mx.length > 0) return true
  } catch (error) {
    // ENOTFOUND y ENODATA significan que el dominio no existe o no declara MX.
    // Cualquier otro fallo es de red o del resolver, y no se puede castigar al
    // usuario por eso: se deja pasar.
    if (!esDominioAusente(error)) return true
  }

  try {
    const [v4, v6] = await Promise.all([
      resolve4(dominio).catch(() => [] as string[]),
      resolve6(dominio).catch(() => [] as string[]),
    ])
    return v4.length > 0 || v6.length > 0
  } catch {
    return true
  }
}

function esDominioAusente(error: unknown) {
  const codigo = (error as { code?: string } | null)?.code
  return codigo === 'ENOTFOUND' || codigo === 'ENODATA'
}

/** Solo para tests: vacia la cache entre casos. */
export function resetDomainCache() {
  cache.clear()
}
