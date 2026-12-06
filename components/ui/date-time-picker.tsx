'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  addDays,
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  isValid,
  parse,
  startOfMonth,
  startOfWeek,
  subMonths,
} from 'date-fns'
import { CalendarIcon, ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useLocale } from '@/lib/i18n/client'
import { dateFnsLocale } from '@/lib/i18n/dates'
import { cn } from '@/lib/utils'

/** Same wire format as the native datetime-local input it replaces. */
const VALUE_FORMAT = "yyyy-MM-dd'T'HH:mm"
const WEEK_OPTIONS = { weekStartsOn: 1 } as const
const SLOT_MINUTES = 30
const MOBILE_QUERY = '(max-width: 639px)'

interface Props {
  id?: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
}

function parseValue(value: string) {
  const parsed = parse(value, VALUE_FORMAT, new Date())
  return isValid(parsed) ? parsed : null
}

/**
 * Centra la hora marcada dentro de la lista de horas, que es más alta que el hueco visible.
 * Se llama desde el ref de la lista: el contenido del Popover solo existe una vez abierto, así
 * que un efecto corriendo con `open` llegaba antes que la lista y no encontraba nada. Desde el
 * ref ocurre en el mismo commit, antes del primer pintado: la lista se abre ya en la hora
 * elegida, sin saltar a la vista.
 */
export function scrollSelectedIntoView(list: HTMLElement | null): void {
  const active = list?.querySelector<HTMLElement>('[data-selected="true"]')
  if (!list || !active) return
  // `offsetTop` se mide contra el ancestro posicionado (el wrapper del popover o el
  // diálogo), no contra la lista, que es estática. Sin restar el desfase de la lista,
  // la hora elegida queda por debajo del centro y la lista se abre en otra hora.
  const offsetWithinList = active.offsetTop - (list.offsetTop ?? 0)
  list.scrollTop = Math.max(0, offsetWithinList - (list.clientHeight - active.offsetHeight) / 2)
}

/**
 * El ref de la lista de horas: guarda el nodo y lo centra en la hora marcada.
 *
 * Se devuelve como fábrica para poder probar el cableado tal cual: quitar la
 * llamada a `scrollSelectedIntoView` deja la lista abriéndose por arriba y el
 * test lo caza.
 */
export function timeListRefCallback(timeListRef: RefObject<HTMLDivElement | null>) {
  return (node: HTMLDivElement | null) => {
    timeListRef.current = node
    scrollSelectedIntoView(node)
  }
}

const TIME_SLOTS = Array.from({ length: (24 * 60) / SLOT_MINUTES }, (_, index) => {
  const minutes = index * SLOT_MINUTES
  return {
    hours: Math.floor(minutes / 60),
    minutes: minutes % 60,
    label: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`,
  }
})

/**
 * El picker flotante necesita el hueco de un lado del campo y, en un móvil de 390x844,
 * ese hueco no da para calendario y horas a la vez: Radix lo coloca fuera de la pantalla
 * y recorta el calendario. Por debajo de `sm` se abre como diálogo centrado, que sí cabe
 * entero; a partir de ahí sigue siendo el popover de siempre.
 */
function useIsMobile() {
  const [isMobile, setIsMobile] = useState(false)

  useEffect(() => {
    const query = matchMedia(MOBILE_QUERY)
    const update = () => setIsMobile(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  return isMobile
}

export function DateTimePicker({ id, value, onChange, disabled }: Props) {
  const { locale, t } = useLocale()
  const names = dateFnsLocale(locale)
  const selected = parseValue(value)
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(() => startOfMonth(selected ?? new Date()))
  const timeListRef = useRef<HTMLDivElement>(null)
  const isMobile = useIsMobile()

  // Dos disparadores porque Radix monta el contenido en el primer `open` (ahí entra el ref) y
  // después lo deja en el DOM al cerrar, con data-state="closed" (ahí entra el efecto de
  // `open`). Los dos son anteriores al pintado, así que la lista no salta a la vista.
  // El ref va memorizado para no volver a centrar con cada render: si se elige un día con
  // la lista abierta, no debe moverse de donde la dejó quien está eligiendo la hora.
  const attachTimeList = useMemo(() => timeListRefCallback(timeListRef), [timeListRef])

  useLayoutEffect(() => {
    if (!open) return
    scrollSelectedIntoView(timeListRef.current)
  }, [open])

  const days = useMemo(() => eachDayOfInterval({
    start: startOfWeek(startOfMonth(month), WEEK_OPTIONS),
    end: endOfWeek(endOfMonth(month), WEEK_OPTIONS),
  }), [month])

  const weekdays = useMemo(() => {
    const first = startOfWeek(new Date(), WEEK_OPTIONS)
    return Array.from({ length: 7 }, (_, index) => format(addDays(first, index), 'EEEEE', { locale: names }))
  }, [names])

  // Opening is an event, not an effect: land on the month the value points at.
  function handleOpenChange(next: boolean) {
    if (next) setMonth(startOfMonth(parseValue(value) ?? new Date()))
    setOpen(next)
  }

  function commit(date: Date) {
    onChange(format(date, VALUE_FORMAT))
  }

  function pickDay(day: Date) {
    const base = selected ?? new Date()
    const next = new Date(day)
    next.setHours(base.getHours(), base.getMinutes(), 0, 0)
    commit(next)
  }

  function pickTime(hours: number, minutes: number) {
    const next = new Date(selected ?? month)
    next.setHours(hours, minutes, 0, 0)
    commit(next)
    setOpen(false)
  }

  const trigger = (onClick?: () => void) => (
    <Button
      id={id}
      type="button"
      variant="outline"
      disabled={disabled}
      onClick={onClick}
      className="h-11 w-full justify-between px-3 font-normal sm:h-10"
    >
      <span className={cn(!selected && 'text-body')}>
        {selected ? format(selected, 'd MMM yyyy, HH:mm', { locale: names }) : t('common.pickDateTime')}
      </span>
      <CalendarIcon className="size-4 shrink-0 opacity-60" />
    </Button>
  )

  const picker = (
    <>
      <div className="p-3">
        <div className={cn('flex items-center justify-between gap-2 pb-2', isMobile && 'pr-10')}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t('common.previousMonth')}
            onClick={() => setMonth((current) => subMonths(current, 1))}
          >
            <ChevronLeft />
          </Button>
          <span aria-live="polite" className="text-sm font-medium">{format(month, 'MMMM yyyy', { locale: names })}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t('common.nextMonth')}
            onClick={() => setMonth((current) => addMonths(current, 1))}
          >
            <ChevronRight />
          </Button>
        </div>

        {/* Days are plain buttons in a labeled group: a role="grid" would demand
            rows and arrow-key focus that this picker doesn't implement. */}
        <div className="grid grid-cols-7 justify-items-center gap-0.5" role="group" aria-label={t('common.days')}>
          {weekdays.map((weekday, index) => (
            <span key={index} className="grid h-8 place-items-center text-xs text-body">
              {weekday}
            </span>
          ))}
          {days.map((day) => {
            const isSelected = Boolean(selected && isSameDay(day, selected))
            const isToday = isSameDay(day, new Date())
            return (
              <button
                key={day.toISOString()}
                type="button"
                aria-pressed={isSelected}
                aria-label={format(day, 'd MMMM yyyy', { locale: names })}
                onClick={() => pickDay(day)}
                className={cn(
                  'grid h-8 w-9 place-items-center rounded-sm text-sm transition-colors can-hover:hover:bg-muted',
                  !isSameMonth(day, month) && 'text-body/60',
                  isToday && !isSelected && 'font-semibold text-foreground',
                  isSelected && 'bg-foreground text-primary-foreground can-hover:hover:bg-foreground'
                )}
              >
                {format(day, 'd')}
              </button>
            )
          })}
        </div>
      </div>

      {/* Hours are plain buttons in a labeled group: a role="listbox" would demand
          aria-activedescendant and arrow-key focus management that this picker doesn't
          implement. The chosen hour is exposed with aria-pressed, the button-valid way
          to say "selected". data-selected is what centres the list on open. */}
      <div
        ref={attachTimeList}
        className="max-h-64 w-full overflow-y-auto p-2 sm:w-32"
        role="group"
        aria-label={t('common.time')}
      >
        {TIME_SLOTS.map((slot) => {
          const isSelected = Boolean(
            selected && selected.getHours() === slot.hours && selected.getMinutes() === slot.minutes
          )
          return (
            <button
              key={slot.label}
              type="button"
              aria-pressed={isSelected}
              data-selected={isSelected}
              onClick={() => pickTime(slot.hours, slot.minutes)}
              className={cn(
                'w-full rounded-sm px-3 py-1.5 text-left font-mono text-sm transition-colors can-hover:hover:bg-muted',
                isSelected && 'bg-foreground text-primary-foreground can-hover:hover:bg-foreground'
              )}
            >
              {slot.label}
            </button>
          )
        })}
      </div>
    </>
  )

  // En escritorio el picker vive dentro del Dialog de ShiftModal, cuyo bloqueo de scroll
  // frena la rueda fuera del diálogo: un Popover modal se hace cargo de su propio contenido.
  // En móvil no cabe al lado del campo, así que se abre como diálogo centrado.
  if (isMobile) {
    return (
      <>
        {trigger(() => handleOpenChange(true))}
        <Dialog open={open} onOpenChange={handleOpenChange}>
          <DialogContent
            aria-describedby={undefined}
            className="max-h-[calc(100dvh-2rem)] gap-0 overflow-y-auto p-0 sm:max-w-sm"
          >
            <DialogTitle className="sr-only">{t('common.pickDateTime')}</DialogTitle>
            <div className="flex flex-col divide-y">{picker}</div>
          </DialogContent>
        </Dialog>
      </>
    )
  }

  return (
    <Popover modal open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{trigger()}</PopoverTrigger>
      <PopoverContent className="flex w-auto flex-col divide-y sm:flex-row sm:divide-x sm:divide-y-0">
        {picker}
      </PopoverContent>
    </Popover>
  )
}
