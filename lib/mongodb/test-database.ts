import type { Db } from 'mongodb'

/**
 * Deja vacía la base de una suite de integración sin tocar el catálogo.
 *
 * Dos motivos, los dos vistos en un replica set local:
 *
 *  - `dropDatabase()` devuelve antes de que la base termine de caer, y en esa
 *    ventana cualquier `createCollection` responde «Cannot create collection …
 *    - database is in the process of being dropped». Mongoose crea las
 *    colecciones en cuanto conecta (`autoCreate`), así que la creación se
 *    cruzaba con el borrado y las suites morían en el `beforeAll` sin ejecutar
 *    un solo test.
 *  - Borrar y recrear colecciones en cada test (con varios ficheros de suites
 *    en paralelo) llena el mongod de `createCollection` simultáneos sobre el
 *    mismo namespace; en 6.0 acaba en «Conflicted registering namespace» y, con
 *    él, en un panic de WiredTiger que tumba el servidor de prueba a mitad de
 *    la tanda.
 *
 * Vaciar los documentos no toca el catálogo: las colecciones y sus índices se
 * crean una vez y el reset es solo un borrado. Es una fixture, no código de la
 * app: solo la importan los tests.
 */
export async function emptyTestDatabase(db: Db): Promise<void> {
  const existing = await db.listCollections({}, { nameOnly: true }).toArray()
  await Promise.all(
    existing
      // Las `system.*` (por ejemplo `system.profile`) no son datos de la app.
      .filter(({ name }) => !name.startsWith('system.'))
      .map(({ name }) => db.collection(name).deleteMany({})),
  )
}
