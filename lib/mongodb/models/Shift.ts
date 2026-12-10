import { Schema, model, models } from 'mongoose'

const CorrectionSchema = new Schema({
  at: { type: Date, required: true },
  by: { type: String, required: true },
  reason: { type: String },
  employeeId: { type: String, required: true },
  startTime: { type: Date, required: true },
  endTime: { type: Date, required: true },
  type: {
    type: String,
    enum: ['shift', 'vacation', 'sick_leave', 'time_off'],
    required: true,
  },
  notes: { type: String },
}, { _id: false })

const ShiftSchema = new Schema({
  businessId: { type: String, required: true, index: true },
  employeeId: { type: String, required: true, index: true },
  startTime: { type: Date, required: true, index: true },
  endTime: { type: Date, required: true },
  type: {
    type: String,
    enum: ['shift', 'vacation', 'sick_leave', 'time_off'],
    required: true,
    default: 'shift',
  },
  notes: { type: String },
  // Cada edicion guarda aqui la version anterior, para que una correccion no
  // borre lo que decia el registro de jornada. `by` es el usuario de la sesion o
  // 'api_key'; `reason` solo va si el cliente lo manda.
  corrections: { type: [CorrectionSchema], default: undefined },
}, { timestamps: true })

ShiftSchema.index({ businessId: 1, startTime: 1 })
ShiftSchema.index({ businessId: 1, employeeId: 1, startTime: 1 })

export const Shift = models.Shift ?? model('Shift', ShiftSchema)
