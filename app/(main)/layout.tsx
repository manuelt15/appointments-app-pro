import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import Sidebar from '@/components/layout/Sidebar'
import { connectDB } from '@/lib/mongodb/client'
import { Business } from '@/lib/mongodb/models/Business'
import { userBusinessId } from '@/lib/account/user-record'
import { OrphanAccountScreen } from './orphan-account'
import { cn } from '@/lib/utils'

interface MainBusiness {
  _id: { toString(): string }
  name: string
}

/**
 * El armazón del área privada: enlace de salto al contenido y una única
 * `<main>` que es la que lee el foco. Se usa tanto con la barra lateral como sin
 * ella, para que la pantalla de la cuenta huérfana no sea un callejón sin
 * salida fuera del armazón.
 */
function AreaFrame({
  sidebar,
  children,
  mainClassName,
}: {
  sidebar?: React.ReactNode
  children: React.ReactNode
  mainClassName?: string
}) {
  return (
    <div className="flex h-screen overflow-hidden bg-background supports-[height:100dvh]:h-dvh">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-card focus:px-4 focus:py-2 focus:text-foreground focus:outline-2 focus:outline-ring">
        Skip to main content
      </a>
      {sidebar}
      <main
        id="main-content"
        tabIndex={-1}
        className={cn('min-w-0 flex-1 overflow-y-auto overscroll-contain pt-14 md:pt-0', mainClassName)}
      >
        {children}
      </main>
    </div>
  )
}

export default async function MainLayout({ children }: { children: React.ReactNode }) {
  const session = await auth()
  // Sin identidad no hay área privada. Con estrategia JWT el token puede seguir
  // firmado cuando la cuenta ya se borró, y entonces el proxy —que no consulta la
  // base de datos— devuelve `/login` a `/home` y esto a `/login` sin fin. Esa ruta
  // borra la cookie muerta y aterriza en `/login`, ya sin bucle.
  if (!session?.user?.id) redirect('/api/session/expired')

  await connectDB()
  const business = await Business.findOne({ ownerId: session.user.id })
    .select('_id name')
    .lean<MainBusiness>()
  if (!business) {
    // Sin documento de negocio pero con un negocio anotado en la cuenta: existió
    // y ya no está (se borró a mano o un borrado de cuenta murió a mitad). No se
    // ofrece el alta —crear otro encima dejaría los datos viejos colgando y las
    // claves sin dueño— sino la pantalla donde se termina de cerrar la cuenta.
    if (!(await userBusinessId(session.user.id))) redirect('/business/new')

    return (
      <AreaFrame mainClassName="flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-xl">
          <OrphanAccountScreen />
        </div>
      </AreaFrame>
    )
  }

  return (
    <AreaFrame
      sidebar={
        <Sidebar
          business={{ _id: business._id.toString(), name: business.name }}
          user={{ name: session.user.name, email: session.user.email, image: session.user.image, provider: session.user.provider }}
        />
      }
    >
      {children}
    </AreaFrame>
  )
}
