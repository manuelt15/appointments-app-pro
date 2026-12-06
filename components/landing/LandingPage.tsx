import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { StageVideo } from './StageVideo'

const VALUE_POINTS = [
  {
    title: 'Turnos por empleado',
    body: 'Cada persona tiene su agenda: jornada, vacaciones, baja o tiempo libre. Dos turnos de la misma persona no se solapan.',
  },
  {
    title: 'Calendario semanal',
    body: 'Quién trabaja cada día, de un vistazo. Añade o cambia un turno desde la propia celda.',
  },
  {
    title: 'Acceso con Google o GitHub',
    body: 'Entra con la cuenta que ya usas. Sin otra contraseña que recordar.',
  },
]

const ACTIONS = [
  {
    title: 'Descargar la semana en PDF',
    body: 'El cuadrante que estás viendo, listo para imprimir o pasar a quien lo necesite.',
    where: 'Calendario, Descargar esta semana en PDF',
  },
  {
    title: 'Exportar el historial de un mes',
    body: 'Quién trabajó, cuántas horas y quién estuvo ausente, mes a mes.',
    where: 'Historial, Descargar PDF',
  },
  {
    title: 'Ver las horas de cada persona',
    body: 'El total de la semana en la propia fila del empleado, sin sumar a mano.',
    where: 'Calendario, junto a cada nombre',
  },
  {
    title: 'Crear o cambiar un turno desde la celda',
    body: 'Pulsa una celda vacía para añadir un turno, o una que ya tenga algo para cambiarlo.',
    where: 'Calendario, en la propia celda',
  },
]

function ShiftMark() {
  return (
    <svg viewBox="0 0 32 32" className="size-7" aria-hidden="true">
      <rect width="32" height="32" rx="7" className="fill-foreground" />
      <rect x="6" y="8" width="14" height="4.5" rx="2.25" className="fill-background" />
      <rect x="11" y="14.5" width="15" height="4.5" rx="2.25" className="fill-background opacity-70" />
      <rect x="6" y="21" width="10" height="4.5" rx="2.25" className="fill-background opacity-45" />
    </svg>
  )
}

export function LandingPage() {
  return (
    <div lang="es" className="min-h-dvh bg-background text-foreground">
      <header className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-3 sm:px-8">
        <Link
          href="/"
          className="flex min-h-11 items-center gap-2.5 rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
        >
          <ShiftMark />
          <span className="text-sm font-semibold tracking-[-0.02em]">Shift App</span>
        </Link>
        <nav aria-label="Acceso" className="flex items-center gap-1 sm:gap-2">
          <Button asChild variant="ghost" size="lg" className="px-3">
            <Link href="/login">Entrar</Link>
          </Button>
          <Button asChild size="lg" className="hidden sm:inline-flex">
            <Link href="/register">Crear cuenta</Link>
          </Button>
        </nav>
      </header>

      <main>
        <section className="mx-auto max-w-6xl px-5 pt-10 pb-10 sm:px-8 sm:pt-16 sm:pb-14">
          <p className="font-mono text-xs font-medium tracking-[0.12em] text-faint uppercase">
            Planificación de turnos de equipo
          </p>
          <h1 className="mt-4 max-w-2xl text-4xl leading-[1.05] font-semibold tracking-[-0.05em] text-balance sm:text-5xl">
            Quién trabaja y cuándo, en un solo calendario.
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-6 text-body">
            Shift App reúne los turnos de tu equipo en una semana que se lee de un vistazo. Cada empleado con su agenda,
            sin hojas de cálculo ni mensajes sueltos.
          </p>
          <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:items-center">
            <Button asChild size="lg">
              <Link href="/register">Crear cuenta</Link>
            </Button>
            <Button asChild variant="outline" size="lg">
              <Link href="/login">Entrar</Link>
            </Button>
          </div>
          <p className="mt-3 text-xs text-faint">Acceso con Google o GitHub. Sin contraseña nueva.</p>
        </section>

        <section aria-label="Recorrido por el producto" className="landing-stage border-y">
          <div className="mx-auto max-w-6xl px-5 py-12 sm:px-8 sm:py-16">
            <figure className="mx-auto max-w-5xl">
              <div className="overflow-hidden rounded-xl border bg-card shadow-[0_2px_2px_rgb(0_0_0/0.04),0_24px_48px_-12px_rgb(0_0_0/0.28)]">
                <div className="relative flex h-9 items-center gap-2 border-b bg-muted/60 px-4">
                  <span className="size-3 rounded-full bg-[#ff5f57]" aria-hidden="true" />
                  <span className="size-3 rounded-full bg-[#febc2e]" aria-hidden="true" />
                  <span className="size-3 rounded-full bg-[#28c840]" aria-hidden="true" />
                  <span className="pointer-events-none absolute inset-x-0 text-center font-mono text-[11px] text-body">
                    Shift App
                  </span>
                </div>
                <StageVideo />
              </div>
              <figcaption className="mt-3 text-center text-xs text-body">
                Recorrido de 14 segundos: se elige la hora, se crea el turno y aparece en el calendario. Sin sonido.
              </figcaption>
            </figure>
          </div>
        </section>

        <section aria-labelledby="valor" className="border-t">
          <div className="mx-auto max-w-6xl px-5 py-14 sm:px-8 sm:py-20">
            <h2 id="valor" className="max-w-xl text-[2rem] leading-10 font-semibold tracking-[-0.04em]">
              Lo que resuelve, sin más.
            </h2>
            <ul className="mt-10 grid gap-8 sm:grid-cols-3 sm:gap-6">
              {VALUE_POINTS.map((point, index) => (
                <li key={point.title} className="border-t pt-5">
                  <p className="font-mono text-xs text-faint">0{index + 1}</p>
                  <h3 className="mt-2 text-base font-semibold tracking-[-0.01em]">{point.title}</h3>
                  <p className="mt-2 text-sm leading-5 text-body">{point.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section aria-labelledby="acciones" className="border-t">
          <div className="mx-auto max-w-6xl px-5 py-14 sm:px-8 sm:py-20">
            <div className="max-w-2xl">
              <p className="font-mono text-xs font-medium tracking-[0.12em] text-faint uppercase">Lo que puedes hacer</p>
              <h2 id="acciones" className="mt-3 text-[2rem] leading-10 font-semibold tracking-[-0.04em]">
                Del cuadrante al PDF, sin salir de la app.
              </h2>
              <p className="mt-3 text-base leading-6 text-body">
                Las acciones que haces cada semana están a un par de clics. Estas son las que existen hoy.
              </p>
            </div>

            <ul className="mt-10 grid gap-x-10 gap-y-8 sm:grid-cols-2">
              {ACTIONS.map((action, index) => (
                <li key={action.title} className="border-t pt-5">
                  <div className="flex items-baseline gap-3">
                    <span className="font-mono text-xs text-faint">0{index + 1}</span>
                    <h3 className="text-base font-semibold tracking-[-0.01em]">{action.title}</h3>
                  </div>
                  <p className="mt-2 text-sm leading-5 text-body">{action.body}</p>
                  <p className="mt-2 font-mono text-[11px] text-faint">{action.where}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-5 pb-16 sm:px-8 sm:pb-24">
          <div className="rounded-lg border bg-card px-6 py-10 shadow-[0_1px_1px_rgb(0_0_0/0.04)] sm:px-10 sm:py-12">
            <h2 className="max-w-lg text-[2rem] leading-10 font-semibold tracking-[-0.04em]">
              Empieza por esta semana.
            </h2>
            <p className="mt-3 max-w-xl text-base leading-6 text-body">
              Crea la cuenta con Google o GitHub. En el siguiente paso montas el negocio y el calendario de tu equipo.
            </p>
            <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:items-center">
              <Button asChild size="lg">
                <Link href="/register">Crear cuenta</Link>
              </Button>
              <Button asChild variant="outline" size="lg">
                <Link href="/login">Entrar</Link>
              </Button>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t">
        <div className="mx-auto flex max-w-6xl flex-col gap-1 px-5 py-4 text-xs text-faint sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p className="py-2">Shift App. Planificación de turnos de equipo.</p>
          <nav aria-label="Legal" className="flex items-center gap-4">
            <Link
              href="/privacy"
              className="inline-flex min-h-11 items-center rounded-sm underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/30 can-hover:hover:underline"
            >
              Aviso de privacidad
            </Link>
            <Link
              href="/login"
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-sm px-1 underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/30 can-hover:hover:underline"
            >
              Entrar
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  )
}
