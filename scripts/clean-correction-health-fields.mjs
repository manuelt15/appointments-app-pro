#!/usr/bin/env node
/**
 * Quita `notes` y `type` de los elementos de `shifts.corrections` que los
 * guardaron antes de que el historial de correcciones dejara de conservar datos
 * de salud: las notas de un turno pueden ser médicas y el tipo de ausencia
 * `sick_leave` ya dice que alguien está de baja (art. 9 del RGPD).
 *
 * Sin `--aplicar` solo cuenta y enseña lo que haría. Con `--aplicar` escribe.
 * Idempotente: la segunda pasada no encuentra nada que quitar.
 *
 * Uso:
 *   MONGODB_URI="mongodb+srv://.../base" node scripts/clean-correction-health-fields.mjs
 *   MONGODB_URI="mongodb+srv://.../base" node scripts/clean-correction-health-fields.mjs --aplicar
 */
import { pathToFileURL } from 'node:url'
import { MongoClient } from 'mongodb'

export const healthCorrectionFilter = {
  corrections: {
    $elemMatch: { $or: [{ notes: { $exists: true } }, { type: { $exists: true } }] },
  },
}

export async function cleanCorrectionHealthFields(db, { apply = false, log = console.log } = {}) {
  const shifts = db.collection('shifts')
  const total = await shifts.countDocuments()
  const affected = await shifts.countDocuments(healthCorrectionFilter)

  log(`Base de datos: ${db.databaseName}`)
  log(`Turnos en total: ${total}`)
  log(`Turnos con correcciones que guardan notas o tipo: ${affected}`)

  if (affected === 0) {
    log('Nada que migrar.')
    return { total, affected: 0, updated: 0, left: 0 }
  }

  if (!apply) {
    log('\nModo simulación. Para escribirlo de verdad, repite con --aplicar.')
    return { total, affected, updated: 0, left: affected }
  }

  // Se quita campo a campo con arrayFilters para no tocar el resto del elemento
  // ni los elementos de la corrección que no llevan esos campos.
  const result = await shifts.updateMany(
    healthCorrectionFilter,
    { $unset: { 'corrections.$[n].notes': '', 'corrections.$[t].type': '' } },
    { arrayFilters: [{ 'n.notes': { $exists: true } }, { 't.type': { $exists: true } }] },
  )
  const left = await shifts.countDocuments(healthCorrectionFilter)
  log(`\nTurnos actualizados: ${result.modifiedCount}. Quedan con notas o tipo en correcciones: ${left}.`)
  return { total, affected, updated: result.modifiedCount, left }
}

/**
 * Ejecuta la limpieza y devuelve el código de salida de la CLI. Con `--aplicar`,
 * si quedan turnos con notas o tipo después de escribir, el proceso debe salir
 * con error: un remanente no puede pasar por una migración correcta.
 */
export async function runCleanup({ db, apply = false, log = console.log, error = console.error }) {
  const result = await cleanCorrectionHealthFields(db, { apply, log })
  if (apply && result.left > 0) {
    error(`ERROR: quedan ${result.left} turnos con notas o tipo en correcciones tras --aplicar.`)
    return 1
  }
  return 0
}

async function main() {
  const uri = process.env.MONGODB_URI
  const apply = process.argv.includes('--aplicar')

  if (!uri) {
    console.error('Falta MONGODB_URI. Ejemplo:')
    console.error('  MONGODB_URI="mongodb+srv://.../base" node scripts/clean-correction-health-fields.mjs')
    process.exit(1)
  }

  // El driver nativo no crea índices ni colecciones por conectar; las opciones
  // de Mongoose (`autoIndex`, `autoCreate`) no existen aquí y lanzan
  // MongoParseError antes de conectar.
  const client = new MongoClient(uri)
  await client.connect()
  try {
    const db = client.db(process.env.MONGODB_DB || undefined)
    // Sin nombre de base en la cadena, el driver cae en "test" y el script diría
    // que no hay nada que migrar mientras la base real sigue igual.
    if (db.databaseName === 'test') {
      console.error('La cadena no lleva nombre de base y el driver cae en "test".')
      console.error('Anade la base al final de MONGODB_URI o pasa MONGODB_DB=nombre-de-la-base.')
      process.exitCode = 1
      return
    }
    process.exitCode = await runCleanup({ db, apply })
  } finally {
    await client.close()
  }
}

const invokedAsScript = process.argv[1] ? pathToFileURL(process.argv[1]).href === import.meta.url : false
if (invokedAsScript) {
  await main()
}
