#!/usr/bin/env node
/**
 * Rellena `users.businessId` en las cuentas que se crearon antes de que ese
 * campo existiera.
 *
 * El borrado de cuenta usa esa copia para alcanzar empleados, turnos, candados y
 * claves cuando el documento del negocio ya no está (ver
 * `lib/account/user-record.ts`). Las cuentas nuevas lo reciben al crear su
 * negocio; las antiguas se quedan sin él hasta que corre este script.
 *
 * Sin --apply solo enseña lo que haría. Con --apply escribe. Idempotente: la
 * segunda vez solo mira las cuentas a las que todavía les falta el campo, y
 * cuando no queda ninguna no toca nada.
 *
 * Uso:
 *   MONGODB_URI="mongodb+srv://..." node scripts/backfill-user-business-id.mjs
 *   MONGODB_URI="mongodb+srv://..." node scripts/backfill-user-business-id.mjs --apply
 *
 * Nunca imprime correos ni contraseñas: solo el identificador de la cuenta y el
 * nombre del negocio que se le va a anotar.
 */
import { MongoClient } from 'mongodb'

const uri = process.env.MONGODB_URI
const apply = process.argv.includes('--apply')

if (!uri) {
  console.error('Falta MONGODB_URI. Ejemplo:')
  console.error('  MONGODB_URI="mongodb+srv://..." node scripts/backfill-user-business-id.mjs')
  process.exit(1)
}

const client = new MongoClient(uri)
await client.connect()
const db = client.db()
const users = db.collection('users')
const businesses = db.collection('businesses')

// Sin campo, o con el campo vacío: las dos formas cuentan como "falta".
const missing = { $or: [{ businessId: { $exists: false } }, { businessId: null }, { businessId: '' }] }

const pending = await users.find(missing, { projection: { _id: 1 } }).toArray()
const total = await users.countDocuments()

console.log(`Base de datos: ${db.databaseName}`)
console.log(`Cuentas en total: ${total}`)
console.log(`Cuentas sin businessId: ${pending.length}`)

const found = []
const withoutBusiness = []

for (const user of pending) {
  const ownerId = user._id.toString()
  const business = await businesses.findOne({ ownerId }, { projection: { _id: 1, name: 1 } })
  if (!business) {
    withoutBusiness.push(ownerId)
    continue
  }
  found.push({ userId: user._id, businessId: business._id.toString(), name: business.name })
  console.log(`  - cuenta ${ownerId} -> negocio "${business.name}" (${business._id})`)
}

if (withoutBusiness.length > 0) {
  console.log(`\nCuentas sin negocio (se dejan como están): ${withoutBusiness.length}`)
  for (const ownerId of withoutBusiness) console.log(`  - ${ownerId}`)
}

if (found.length === 0) {
  console.log('\nNada que rellenar.')
} else if (!apply) {
  console.log(`\nModo ensayo. Para escribirlo de verdad, repite con --apply (${found.length} cuentas).`)
} else {
  let updated = 0
  for (const { userId, businessId } of found) {
    // El filtro repite la condición: si otra ejecución ya lo rellenó, no se pisa.
    const result = await users.updateOne({ _id: userId, ...missing }, { $set: { businessId } })
    updated += result.modifiedCount
  }
  const left = await users.countDocuments(missing)
  console.log(`\nRellenadas: ${updated}. Cuentas que siguen sin businessId: ${left}.`)
}

await client.close()
