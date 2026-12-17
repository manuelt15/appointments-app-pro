import { Schema, model, models } from 'mongoose'

// Sesiones cerradas a propósito (`events.signOut` de auth.ts). `_id` es el
// identificador propio del token (`sid`), así que revocar dos veces la misma
// sesión es idempotente. La entrada caduca sola cuando la sesión ya habría
// caducado de todos modos (lib/auth/session-lifetime.ts).
const RevokedSessionSchema = new Schema({
  _id: { type: String, required: true },
  userId: { type: String },
  expiresAt: { type: Date, required: true },
}, { versionKey: false })

RevokedSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export const RevokedSession = models.RevokedSession ?? model('RevokedSession', RevokedSessionSchema)
