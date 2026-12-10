import { describe, expect, it } from 'vitest'
import { es } from '@/lib/i18n/dictionaries/es'
import { en } from '@/lib/i18n/dictionaries/en'

const CONTACT = '**manueltorres1512@gmail.com**'

// El aviso prometía «todos los datos» y a la vez decía que los turnos se
// conservan cuatro años. El borrado de cuenta se los lleva, así que el texto
// tiene que contar lo que hace el código, sin plazos inventados.
describe('aviso de privacidad: lo que de verdad borra la cuenta', () => {
  it('dice que caen el negocio, los empleados, los turnos históricos y las claves', () => {
    expect(es['privacy.rightsBody']).toContain('el negocio, sus empleados, sus turnos (también los históricos)')
    expect(es['privacy.rightsBody']).toContain('claves de API')
    expect(en['privacy.rightsBody']).toContain(
      'the business, its employees, its shifts (including past shifts)',
    )
    expect(en['privacy.rightsBody']).toContain('API keys')
  })

  it('avisa de que la sesión se cierra en todos los dispositivos', () => {
    expect(es['privacy.rightsBody']).toContain('la sesión se cierra en todos los dispositivos')
    expect(en['privacy.rightsBody']).toContain('the session is closed on every device')
  })

  it('pide descargar la copia antes, porque después no se recupera', () => {
    expect(es['privacy.rightsBody']).toContain('no hay forma de recuperarlo después')
    expect(es['privacy.rightsBody']).toContain('descarga la copia en PDF antes')
    expect(en['privacy.rightsBody']).toContain('there is no way to recover it afterwards')
    expect(en['privacy.rightsBody']).toContain('download the PDF copy first')
  })

  it('mantiene el correo de contacto para el resto de derechos', () => {
    expect(es['privacy.rightsBody']).toContain(CONTACT)
    expect(en['privacy.rightsBody']).toContain(CONTACT)
  })

  it('no promete turnos conservados cuando la cuenta se borra', () => {
    // El plazo de cuatro años vale mientras la cuenta existe; el borrado se lo
    // lleva. Las dos frases tienen que decir lo mismo.
    expect(es['privacy.retentionBody']).toContain('si se borra la cuenta, el registro de jornada se borra con ella')
    expect(en['privacy.retentionBody']).toContain(
      'if the account is deleted, the working-time record is deleted with it',
    )
  })

  it('avisa de que las claves de API planifican sin las notas de salud', () => {
    // Lo que hace app/api/shifts: la clave delegada recibe el turno sin `notes`.
    // El aviso no puede decir que el dato de salud solo lo ve la cuenta.
    expect(es['privacy.healthBody']).toContain('claves de API que se usan para planificar reciben los turnos sin esas notas')
    expect(en['privacy.healthBody']).toContain('API keys used for planning receive the shifts without those notes')
    expect(es['privacy.healthBody']).not.toContain('no se comparte con nadie más')
  })

  it('identifica al responsable en ambos idiomas y solo deja pendiente la revisión jurídica', () => {
    for (const [dictionary, location, review] of [
      [es, 'Madrid, España', 'revisión jurídica'],
      [en, 'Madrid, Spain', 'legal review'],
    ] as const) {
      const controller = dictionary['privacy.controllerBody']
      expect(controller).toContain('**Manuel Torres**')
      expect(controller).toContain(location)
      expect(controller).toContain(CONTACT)
      expect(controller).not.toMatch(/\[|NIF|tax ID/)
      expect(dictionary['privacy.draftTitle']).toMatch(new RegExp(review, 'i'))
      expect(dictionary['privacy.draftBody']).not.toMatch(/\[|corchetes|brackets/)
    }
  })

  it('describe el alta solo a través de Google y GitHub', () => {
    for (const dictionary of [es, en]) {
      const notice = dictionary['privacy.dataAccount']
      expect(notice).toContain('Google')
      expect(notice).toContain('GitHub')
      expect(notice).not.toMatch(/contraseña|password/i)
    }
  })
})
