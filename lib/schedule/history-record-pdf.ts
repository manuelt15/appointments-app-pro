import moment from 'moment-timezone'
import { formatDate } from '@/lib/i18n/dates'
import type { Locale } from '@/lib/i18n/locales'
import { t } from '@/lib/i18n/translate'
import { createSheet, MARGIN, SOFT } from './pdf-sheet'

export interface HistoryRecordPdfInput {
  locale: Locale
  businessName: string
  monthLabel: string
  timeZone: string
  rows: { employee: string; start: string; end: string }[]
}

/** Ancho para la hora más larga con desfase («Wed 21 Sep 2022 23:00 (UTC+04:30)»). */
const TIME_COLUMN_WIDTH = 154

/** La hora de reloj se repite cuando otro desfase cercano de la zona lleva a esa misma hora. */
function isRepeatedWallClock(instant: moment.Moment) {
  return [-1, 1].some((days) => {
    const offset = instant.clone().add(days, 'day').utcOffset()
    const shift = instant.utcOffset() - offset
    return shift !== 0 && instant.clone().add(shift, 'minutes').utcOffset() === offset
  })
}

/**
 * Un instante con el reloj del negocio. La hora sale de la zona del negocio, nunca
 * de un `Date` local: en la zona del navegador esa hora puede no existir. Al
 * `Date` solo se le pide el nombre del día y del mes, a mediodía.
 */
function formatInstant(value: Date, timeZone: string, datePattern: string, locale: Locale) {
  const instant = moment(value).tz(timeZone)
  const day = new Date(instant.year(), instant.month(), instant.date(), 12)
  const offset = isRepeatedWallClock(instant) ? ` (UTC${instant.format('Z')})` : ''
  return `${formatDate(day, datePattern, locale)} ${instant.format('HH:mm')}${offset}`
}

/** Registro de jornada: quién y de cuándo a cuándo. Sin sumas, tipos ni notas. */
export async function buildHistoryRecordPdf(input: HistoryRecordPdfInput) {
  const { locale, timeZone } = input
  const sheet = await createSheet()
  const { bold, contentWidth, text, heading, table } = sheet
  const instant = (value: string) => formatInstant(new Date(value), timeZone, 'EEE d MMM yyyy', locale)

  text(input.businessName, MARGIN, sheet.cursor - 12, { size: 16, font: bold, width: contentWidth })
  sheet.advance(30)
  text(`${t(locale, 'pdf.record')} - ${input.monthLabel}`, MARGIN, sheet.cursor, { size: 11, color: SOFT })
  sheet.advance(16)
  for (const key of ['pdf.recordNoteOriginal', 'pdf.recordNoteType', 'pdf.recordNoteDaily']) {
    text(t(locale, key), MARGIN, sheet.cursor, { size: 8, color: SOFT, width: contentWidth })
    sheet.advance(11)
  }

  heading(t(locale, 'pdf.recordIntervals'))
  table(
    [
      { label: t(locale, 'history.colEmployee'), width: contentWidth - 2 * TIME_COLUMN_WIDTH },
      { label: t(locale, 'history.recordStart'), width: TIME_COLUMN_WIDTH },
      { label: t(locale, 'history.recordEnd'), width: TIME_COLUMN_WIDTH },
    ],
    input.rows.map((row) => [row.employee, instant(row.start), instant(row.end)]),
  )

  const generated = formatInstant(new Date(), timeZone, 'd MMM yyyy', locale)
  return sheet.save(t(locale, 'pdf.generated', { date: generated }))
}
