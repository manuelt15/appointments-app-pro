import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { connectDB } from '@/lib/mongodb/client'
import { Business } from '@/lib/mongodb/models/Business'
import { LandingPage } from '@/components/landing/LandingPage'

export const metadata: Metadata = {
  title: 'Shift App: turnos de equipo',
  description:
    'Organiza quién trabaja y cuándo. Turnos por empleado, calendario semanal y acceso con Google o GitHub.',
}

export default async function RootPage() {
  const session = await auth()
  if (!session?.user?.id) return <LandingPage />

  await connectDB()
  const business = await Business.findOne({ ownerId: session.user.id })
  if (!business) redirect('/business/new')

  redirect('/home')
}
