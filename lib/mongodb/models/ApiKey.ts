import { Schema, model, models } from 'mongoose'

const ApiKeySchema = new Schema({
  businessId: { type: String, required: true, index: true },
  name: { type: String, required: true },
  keyHash: { type: String, required: true, unique: true },
  lastUsedAt: { type: Date },
  // Obligatoria: resolveAuth rechaza una clave sin fecha, y el esquema no debe
  // admitir filas que la verificacion no puede validar.
  expiresAt: { type: Date, required: true },
}, { timestamps: true })

export const ApiKey = models.ApiKey ?? model('ApiKey', ApiKeySchema)
