import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { clientPromise, connectDB } from '@/lib/mongodb/client'
import { emailLookup } from './email'

const CredentialsSchema = z.object({
  email: z.email(),
  password: z.string().min(8),
})

export type AuthorizedUser = {
  id: string
  email: string
  name?: string
  image?: string
}

// Hash de coste 12 contra el que se compara cuando el correo no existe o la
// cuenta no tiene contraseña (una cuenta OAuth). No es una credencial: sin
// esta comparación, un intento contra un correo desconocido vuelve sin gastar
// bcrypt y el tiempo de respuesta delata qué direcciones están registradas.
const DUMMY_PASSWORD_HASH = '$2b$12$7xm1s37OviNqL9if6uEaOulqFmY5YzNNTrblUwO2scDUiSMn9nQ4O'

// Se busca con la misma normalización y collation que el alta. Sin esto, quien
// se registraba como Ana@Example.COM (el alta guarda ana@example.com) no podía
// entrar después, ni con su contraseña: el acceso buscaba el correo tal cual.
// De paso deja entrar a las cuentas antiguas guardadas con mayúsculas.
export async function authorizeWithPassword(credentials: unknown): Promise<AuthorizedUser | null> {
  const parsed = CredentialsSchema.safeParse(credentials)
  if (!parsed.success) return null

  await connectDB()
  const client = await clientPromise
  const { filter, options } = emailLookup(parsed.data.email)
  const user = await client.db().collection('users').findOne(filter, options)

  // Con el correo desconocido (o una cuenta sin contraseña) se compara igual
  // contra el hash de relleno: mismo coste y misma respuesta que una
  // contraseña equivocada.
  const valid = await bcrypt.compare(parsed.data.password, user?.password ?? DUMMY_PASSWORD_HASH)
  if (!valid || !user) return null

  return { id: user._id.toString(), email: user.email, name: user.name, image: user.image }
}
