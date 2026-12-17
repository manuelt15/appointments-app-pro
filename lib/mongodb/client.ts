import mongoose from 'mongoose'
import { MongoClient } from 'mongodb'
import { ensureUserEmailIndex } from './indexes'

const MONGODB_URI = process.env.MONGODB_URI!

if (!MONGODB_URI) throw new Error('MONGODB_URI is not defined')

interface MongooseCache {
  conn: typeof mongoose | null
  promise: Promise<typeof mongoose> | null
}

interface MongoClientCache {
  client: MongoClient | null
  promise: Promise<MongoClient> | null
}

declare global {
  var __mongoose: MongooseCache | undefined
  var __mongoClient: MongoClientCache | undefined
}

// Cache connections across hot reloads in development.
const mongooseCache = globalThis.__mongoose ?? { conn: null, promise: null }
globalThis.__mongoose = mongooseCache

export async function connectDB() {
  if (mongooseCache.conn) return mongooseCache.conn
  if (!mongooseCache.promise) {
    mongooseCache.promise = mongoose.connect(MONGODB_URI)
  }
  try {
    mongooseCache.conn = await mongooseCache.promise
  } catch (error) {
    // Una conexion rechazada no se cachea: la siguiente llamada reintenta.
    mongooseCache.promise = null
    throw error
  }
  return mongooseCache.conn
}

const mongoClientCache = globalThis.__mongoClient ?? { client: null, promise: null }
globalThis.__mongoClient = mongoClientCache

export function connectMongoClient(): Promise<MongoClient> {
  if (mongoClientCache.promise) return mongoClientCache.promise
  const client = new MongoClient(MONGODB_URI)
  mongoClientCache.client = client
  // The unique index on users.email is what stops two concurrent sign-ups from
  // creating the same account twice. It is built once per process, right after
  // the first connection, and it never takes the app down: ensureUserEmailIndex
  // does not throw, so a database that already holds duplicates still boots and
  // the warning below is the only trace.
  mongoClientCache.promise = client
    .connect()
    .then(async (client) => {
      const result = await ensureUserEmailIndex(client.db())
      if (!result.ok) console.warn(`[mongodb] ${result.message}`)
      return client
    })
    .catch((error) => {
      // Una conexion rechazada no se cachea: la siguiente espera reintenta.
      mongoClientCache.promise = null
      mongoClientCache.client = null
      throw error
    })
  return mongoClientCache.promise
}

// Los consumidores solo hacen `await clientPromise`: cada espera pasa por
// connectMongoClient, que reutiliza la conexion viva o reintenta tras un rechazo.
export const clientPromise: PromiseLike<MongoClient> = {
  then: (onFulfilled, onRejected) => connectMongoClient().then(onFulfilled, onRejected),
}

// Conexion temprana, como antes; el fallo no se pierde: se reintenta en la primera espera.
connectMongoClient().catch(() => {})
