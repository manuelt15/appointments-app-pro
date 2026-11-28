import { describe, expect, it } from 'vitest'
import { deletedNoticeKey } from './deleted-notice'
import { es } from '@/lib/i18n/dictionaries/es'
import { en } from '@/lib/i18n/dictionaries/en'

describe('aviso del login tras cerrar la cuenta', () => {
  it('sin el parámetro no hay aviso', () => {
    expect(deletedNoticeKey(null)).toBeNull()
    expect(deletedNoticeKey('')).toBeNull()
  })

  it('con deleted=1 dice que la cuenta y sus datos ya no están', () => {
    expect(deletedNoticeKey('1')).toBe('auth.accountDeleted')
  })

  it('con la supresión pendiente no dice que los datos ya no están', () => {
    // El borrado se cortó a medias: la cuenta está cerrada, pero los datos
    // todavía pueden estar ahí. La frase de «datos borrados» sería falsa.
    expect(deletedNoticeKey('pending')).toBe('auth.accountDeletionPending')
  })

  it('un valor que no conoce no pinta nada', () => {
    expect(deletedNoticeKey('otra-cosa')).toBeNull()
  })
})

describe('el texto de la supresión pendiente dice lo que el código garantiza', () => {
  // La cuenta está cerrada y el acceso, cortado, pero la supresión solo queda
  // pendiente de revisión: sin prometer que se complete sola, ni que no haya
  // plazos que el cron no controla.
  it('en español, las dos cadenas dicen cerrada, cortada y pendiente de revisión', () => {
    for (const text of [
      es['settings.account.deletionPending'],
      es['auth.accountDeletionPending'],
    ]) {
      expect(text).toContain('cerrada')
      expect(text).toContain('acceso, cortado')
      expect(text).toContain('queda pendiente')
      expect(text).toContain('pendiente de revisión')
      expect(text).not.toContain('no necesitas hacer nada más')
      expect(text).not.toMatch(/en \d+ (horas?|días?)/)
    }
  })

  it('en inglés, las dos cadenas dicen lo mismo', () => {
    for (const text of [
      en['settings.account.deletionPending'],
      en['auth.accountDeletionPending'],
    ]) {
      expect(text).toContain('closed')
      expect(text).toContain('access is cut off')
      expect(text).toContain('pending review')
      expect(text).not.toContain('will be completed')
      expect(text).not.toContain('nothing else you need to do')
      expect(text).not.toMatch(/in \d+ (hours?|days?)/)
    }
  })
})
