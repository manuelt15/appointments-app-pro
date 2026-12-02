#!/usr/bin/env node
/**
 * Revoca (borra) las claves API antiguas de un negocio y su usuario: las que no
 * tienen fecha de caducidad, o las que ya caducaron y siguen en la base de datos.
 *
 * El alcance es obligatorio: `--business` limita la consulta a ese negocio y
 * `--user` comprueba que es su dueño antes de tocar nada. Sin los dos, el script
 * se para: nunca borra claves de todos los negocios.
 *
 * Por defecto hace ensayo: enseña de qué negocio son las claves y qué haría, sin
 * borrar. El borrado exige `--apply`. Idempotente.
 *
 * Uso:
 *   MONGODB_URI="mongodb+srv://..." node scripts/revoke-old-keys.mjs --business=<id> --user=<ownerId>
 *   MONGODB_URI="mongodb+srv://..." node scripts/revoke-old-keys.mjs --business=<id> --user=<ownerId> --apply
 *
 * Nunca imprime el hash ni el valor de una clave: solo el nombre y las fechas.
 * No toca claves con caducidad futura, que son las del diseño nuevo.
 */
import { MongoClient, ObjectId } from 'mongodb'

function arg(name) {
  const prefix = `--${name}=`
  const match = process.argv.find((value) => value.startsWith(prefix))
  return match ? match.slice(prefix.length) : null
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

const uri = process.env.MONGODB_URI
const apply = process.argv.includes('--apply')
const businessId = arg('business')
const userId = arg('user')

if (!uri) {
  fail('Falta MONGODB_URI. Ejemplo:\n  MONGODB_URI="mongodb+srv://..." node scripts/revoke-old-keys.mjs --business=<id> --user=<ownerId>')
}

if (!businessId || !ObjectId.isValid(businessId)) {
  fail('Falta --business=<id> o no es un ObjectId válido. El script no borra nada sin acotar el negocio.')
}

if (!userId) {
  fail('Falta --user=<ownerId>. El script no borra nada sin acotar el usuario dueño del negocio.')
}

const client = new MongoClient(uri)
await client.connect()
const db = client.db()
const businesses = db.collection('businesses')
const keys = db.collection('apikeys')

const business = await businesses.findOne(
  { _id: new ObjectId(businessId) },
  { projection: { name: 1, ownerId: 1 } },
)

if (!business) {
  await client.close()
  fail(`No existe el negocio ${businessId}. No se toca nada.`)
}

if (business.ownerId !== userId) {
  await client.close()
  fail(`El negocio ${businessId} no es de la cuenta ${userId} (dueño: ${business.ownerId}). No se toca nada.`)
}

const now = new Date()
// El filtro del negocio va en la consulta, no solo en el borrado: lo que se
// enseña en el ensayo es exactamente lo que se borraría.
const scope = {
  businessId,
  $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $lte: now } }],
}

const cursor = keys.find(scope, { projection: { keyHash: 0 } })
const doomed = await cursor.toArray()
const total = await keys.countDocuments({ businessId })

console.log(`Base de datos: ${db.databaseName}`)
console.log(`Negocio: "${business.name}" (${businessId})`)
console.log(`Cuenta dueña: ${userId}`)
console.log(`Claves del negocio: ${total}`)
console.log(`Claves sin caducidad o ya caducadas: ${doomed.length}`)

for (const key of doomed) {
  const expiry = key.expiresAt ? `caducó el ${new Date(key.expiresAt).toISOString().slice(0, 10)}` : 'sin caducidad'
  console.log(`  - ${key.name} (creada el ${new Date(key.createdAt).toISOString().slice(0, 10)}, ${expiry})`)
}

if (doomed.length === 0) {
  console.log('Nada que revocar.')
} else if (!apply) {
  console.log('\nModo ensayo: no se ha borrado nada. Para borrar estas claves, repite con --apply.')
} else {
  const result = await keys.deleteMany({ ...scope, _id: { $in: doomed.map((key) => key._id) } })
  const left = await keys.countDocuments({ businessId })
  console.log(`\nBorradas: ${result.deletedCount}. Quedan en el negocio: ${left}.`)
  if (left > 0) console.log('Las que quedan tienen caducidad futura: son las del diseño nuevo.')
}

await client.close()
