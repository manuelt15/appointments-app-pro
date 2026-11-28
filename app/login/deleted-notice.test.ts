import { describe, expect, it } from 'vitest'
import { deletedNoticeKey } from './deleted-notice'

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
