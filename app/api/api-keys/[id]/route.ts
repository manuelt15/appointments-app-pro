import { NextRequest } from 'next/server'
import { resolveAuth } from '@/lib/api/auth'
import { apiSuccess, apiError } from '@/lib/api/response'
import { connectDB } from '@/lib/mongodb/client'
import { ApiKey } from '@/lib/mongodb/models/ApiKey'

/** Un `_id` de clave es 24 hex; cualquier otra cosa se responde 404 sin tocar Mongo. */
const keyIdPattern = /^[a-f\d]{24}$/i

export async function DELETE(_req: NextRequest, ctx: RouteContext<'/api/api-keys/[id]'>) {
  const auth = await resolveAuth(_req)
  if (!auth) return apiError('Unauthorized', 401)
  if (auth.authType !== 'session') return apiError('A signed-in owner session is required', 403)

  const { id } = await ctx.params
  if (!keyIdPattern.test(id)) return apiError('Not found', 404)

  await connectDB()
  const key = await ApiKey.findOneAndDelete({ _id: id, businessId: auth.businessId })
  if (!key) return apiError('Not found', 404)
  return apiSuccess({ deleted: true })
}
