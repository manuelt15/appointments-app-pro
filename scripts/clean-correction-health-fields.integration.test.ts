import { spawnSync } from 'node:child_process'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { MongoClient, ObjectId, type Db } from 'mongodb'

// Prueba real contra el mongod local en una base desechable. La suite se salta
// si la URI no es local o la base no parece desechable, porque borra la base
// entera. Nunca debe apuntarse a appointments-pro.
//
//   MONGODB_TEST_URI=mongodb://127.0.0.1:27017/ap17_migracion_prueba \
//     npx vitest run scripts/clean-correction-health-fields.integration.test.ts
const uri = process.env.MONGODB_TEST_URI ?? ''
let baseName = ''
let throwaway = false
if (uri) {
  try {
    const parsed = new URL(uri)
    baseName = parsed.pathname.replace(/^\//, '')
    throwaway =
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      /(probe|test|prueba)/i.test(baseName) &&
      baseName !== 'appointments-pro'
  } catch {
    throwaway = false
  }
}

const suite = throwaway ? describe : describe.skip
const script = 'scripts/clean-correction-health-fields.mjs'

function runCli(args: string[] = []) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, MONGODB_URI: uri, MONGODB_DB: '' },
  })
}

const employeeId = '507f1f77bcf86cd799439011'
const baseCorrection = () => ({
  at: new Date('2026-01-11T08:00:00.000Z'),
  by: 'u1',
  employeeId,
  startTime: new Date('2026-01-10T09:00:00.000Z'),
  endTime: new Date('2026-01-10T17:00:00.000Z'),
})
const shift = (corrections?: Record<string, unknown>[]) => ({
  _id: new ObjectId(),
  businessId: 'b1',
  employeeId,
  startTime: new Date('2026-01-10T09:00:00.000Z'),
  endTime: new Date('2026-01-10T17:00:00.000Z'),
  type: 'shift',
  ...(corrections ? { corrections } : {}),
})

function seedShifts() {
  return [
    shift([
      { ...baseCorrection(), notes: 'parte medico: lumbalgia' },
      baseCorrection(),
    ]),
    shift([{ ...baseCorrection(), by: 'u2', type: 'sick_leave', notes: 'diagnostico' }]),
    shift([{ ...baseCorrection(), by: 'u3', reason: 'entro a las 10' }]),
    shift(),
  ]
}

let client: MongoClient
let db: Db

async function snapshot() {
  const collections = (await db.listCollections().toArray()).map((item) => item.name).sort()
  const docs = await db.collection('shifts').find().sort({ _id: 1 }).toArray()
  return { collections, docs }
}

suite('scripts/clean-correction-health-fields contra mongod local', () => {
  beforeEach(async () => {
    if (!client) {
      client = new MongoClient(uri)
      await client.connect()
      db = client.db(baseName)
    }
    await db.dropDatabase()
    await db.collection('shifts').insertMany(seedShifts())
  })

  afterAll(async () => {
    await db?.dropDatabase()
    await client?.close()
  })

  it('en simulación no cambia nada y no crea colecciones nuevas', async () => {
    const before = await snapshot()

    const result = runCli()
    console.log(`[cli simulación] exit ${result.status}\n${result.stdout}${result.stderr}`)

    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('Turnos en total: 4')
    expect(result.stdout).toContain('Turnos con correcciones que guardan notas o tipo: 2')
    expect(result.stdout).toContain('Modo simulación')
    const after = await snapshot()
    expect(after.collections).toEqual(before.collections)
    expect(after.docs).toHaveLength(before.docs.length)
    expect(after.docs).toEqual(before.docs)
  })

  it('con --aplicar quita notes y type, deja left=0 y conserva el resto', async () => {
    const result = runCli(['--aplicar'])
    console.log(`[cli --aplicar] exit ${result.status}\n${result.stdout}${result.stderr}`)

    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('Turnos actualizados: 2.')
    expect(result.stdout).toContain('Quedan con notas o tipo en correcciones: 0.')
    const docs = await db.collection('shifts').find().sort({ _id: 1 }).toArray()
    expect(docs).toHaveLength(4)
    const corrections = docs.flatMap((doc) => (doc.corrections as Record<string, unknown>[]) ?? [])
    expect(corrections).toHaveLength(4)
    for (const correction of corrections) {
      expect(correction).not.toHaveProperty('notes')
      expect(correction).not.toHaveProperty('type')
      expect(correction).toMatchObject({ by: expect.any(String), employeeId })
      expect(correction.at).toBeInstanceOf(Date)
    }
    expect(corrections.some((correction) => correction.reason === 'entro a las 10')).toBe(true)
  })

  it('la segunda pasada con --aplicar actualiza cero', async () => {
    expect(runCli(['--aplicar']).status).toBe(0)
    const afterFirst = await snapshot()

    const second = runCli(['--aplicar'])
    console.log(`[cli segunda pasada] exit ${second.status}\n${second.stdout}${second.stderr}`)

    expect(second.status).toBe(0)
    expect(second.stderr).toBe('')
    expect(second.stdout).toContain('Nada que migrar.')
    expect(second.stdout).not.toContain('Turnos actualizados:')
    const afterSecond = await snapshot()
    expect(afterSecond.docs).toEqual(afterFirst.docs)
  })
})
