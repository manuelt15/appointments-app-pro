import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { connectDB } from '@/lib/mongodb/client'
import { Business } from '@/lib/mongodb/models/Business'
import { LandingPage } from '@/components/landing/LandingPage'

const DESCRIPTION =
  'Organiza quién trabaja y cuándo. Turnos por empleado, calendario semanal y acceso con Google o GitHub.'

export const metadata: Metadata = {
  title: 'Shift App: turnos de equipo',
  description: DESCRIPTION,
  openGraph: {
    title: 'Shift App: turnos de equipo',
    description: DESCRIPTION,
    siteName: 'Shift App',
    locale: 'es_ES',
    type: 'website',
    images: [
      {
        url: '/shift-app/og.png',
        width: 1200,
        height: 630,
        alt: 'Calendario semanal de Shift App con los turnos del equipo y el aviso Turno creado',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Shift App: turnos de equipo',
    description: DESCRIPTION,
    images: ['/shift-app/og.png'],
  },
}

export default async function RootPage() {
  const session = await auth()
  if (!session?.user?.id) return <LandingPage />

  await connectDB()
  const business = await Business.findOne({ ownerId: session.user.id })
  if (!business) redirect('/business/new')

  redirect('/home')
}
