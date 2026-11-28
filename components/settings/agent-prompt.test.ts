import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { en } from '@/lib/i18n/dictionaries/en'
import { es } from '@/lib/i18n/dictionaries/es'
import type { Locale } from '@/lib/i18n/locales'
import { MCP_SERVER_NAME } from '@/lib/mcp/server-name'
import { agentPrompt } from './agent-prompt'

const ORIGIN = 'https://app.example.com'

/** El `.mcp.json` de la raíz está en `.gitignore`: en un clon recién bajado no existe. */
const LOCAL_MCP_JSON = '.mcp.json'
const dictionaries = { es, en } satisfies Record<Locale, object>

/** Every piece of prose the prompt reads from the dictionaries. */
const PROSE_KEYS = Object.keys(es).filter((key) => key.startsWith('settings.agentPrompt.'))

function prose(locale: Locale, key: string): string {
  return (dictionaries[locale] as Record<string, string>)[key].replace('{origin}', ORIGIN)
}

/** The JSON block alone: everything between the first and the last brace. */
function jsonBlock(prompt: string): string {
  return prompt.slice(prompt.indexOf('{'), prompt.lastIndexOf('}') + 1)
}

const EXPECTED_JSON = `{
  "mcpServers": {
    "${MCP_SERVER_NAME}": {
      "command": "node",
      "args": ["./mcp/dist/index.js"],
      "env": {
        "MCP_API_URL": "${ORIGIN}",
        "MCP_API_KEY": "PASTE_THE_API_KEY_HERE"
      }
    }
  }
}`

/** The prompt with each translated sentence swapped for its key. */
function skeleton(locale: Locale): string {
  return PROSE_KEYS.reduce(
    (text, key) => text.replace(prose(locale, key), `[${key}]`),
    agentPrompt(locale, ORIGIN)
  )
}

describe('agentPrompt', () => {
  it('has prose in the dictionaries for the whole prompt', () => {
    expect(PROSE_KEYS.length).toBeGreaterThanOrEqual(9)
  })

  it.each(['es', 'en'] as const)('writes every sentence of the prompt in %s', (locale) => {
    const prompt = agentPrompt(locale, ORIGIN)
    for (const key of PROSE_KEYS) {
      expect(prompt, `missing ${key}`).toContain(prose(locale, key))
    }
  })

  it('really translates every sentence', () => {
    for (const key of PROSE_KEYS) {
      expect(prose('es', key), `${key} is the same in both languages`).not.toBe(prose('en', key))
    }
  })

  it('leaves no English sentence in the Spanish prompt', () => {
    const spanish = agentPrompt('es', ORIGIN)
    for (const key of PROSE_KEYS) {
      expect(spanish, `untranslated ${key}`).not.toContain(prose('en', key))
    }
    expect(spanish).toContain('No te la inventes nunca')
    expect(spanish).toContain('No lo ocultes ni sigas como si hubiera funcionado')
  })

  it('writes the prompt in English when the session is in English', () => {
    const english = agentPrompt('en', ORIGIN)
    expect(english).toContain('Never invent it')
    expect(english).toContain('show me the real error message and stop')
  })

  it.each(['es', 'en'] as const)('carries the JSON of .mcp.json untouched in %s', (locale) => {
    const prompt = agentPrompt(locale, ORIGIN)
    expect(jsonBlock(prompt)).toBe(EXPECTED_JSON)
    expect(JSON.parse(jsonBlock(prompt))).toEqual({
      mcpServers: {
        [MCP_SERVER_NAME]: {
          command: 'node',
          args: ['./mcp/dist/index.js'],
          env: { MCP_API_URL: ORIGIN, MCP_API_KEY: 'PASTE_THE_API_KEY_HERE' },
        },
      },
    })
  })

  it.each(['es', 'en'] as const)('keeps the build command verbatim in %s', (locale) => {
    const prompt = agentPrompt(locale, ORIGIN)
    expect(prompt).toContain('   cd mcp && npm ci && npm run build')
    expect(prompt).toContain('mcp/dist/index.js')
  })

  it('interpolates the address in both languages and leaves no placeholder', () => {
    for (const locale of ['es', 'en'] as const) {
      const prompt = agentPrompt(locale, ORIGIN)
      expect(prompt).not.toContain('{origin}')
      expect(prompt.split(ORIGIN).length - 1).toBe(2)
    }
  })

  it('names the MCP server turnos', () => {
    expect(JSON.parse(jsonBlock(agentPrompt('es', ORIGIN)))).toHaveProperty(`mcpServers.${MCP_SERVER_NAME}`)
  })

  // Lo que se copia y el fichero del que lee el agente no pueden llamar distinto al servidor:
  // con nombres separados, el agente arranca un servidor que la app no conoce.
  it.skipIf(!existsSync(LOCAL_MCP_JSON))('matches the server name of the local .mcp.json', () => {
    const local = JSON.parse(readFileSync(LOCAL_MCP_JSON, 'utf8')) as {
      mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>
    }
    const names = Object.keys(local.mcpServers)
    expect(names).toEqual([MCP_SERVER_NAME])

    const promptConfig = JSON.parse(jsonBlock(agentPrompt('es', ORIGIN)))
    const sameFileWithLocalValues = {
      mcpServers: Object.fromEntries(
        names.map((name) => [
          name,
          {
            ...local.mcpServers[name],
            // La dirección y la clave son lo único local: el resto tiene que ser idéntico.
            env: { ...local.mcpServers[name].env, MCP_API_URL: ORIGIN, MCP_API_KEY: 'PASTE_THE_API_KEY_HERE' },
          },
        ])
      ),
    }
    expect(promptConfig).toEqual(sameFileWithLocalValues)
  })

  it('keeps the same steps, numbers, JSON and commands in both languages', () => {
    expect(skeleton('es')).toBe(skeleton('en'))
    expect(skeleton('es')).toContain('\n1. [settings.agentPrompt.step1]')
    expect(skeleton('es')).toContain('\n6. [settings.agentPrompt.step6]')
  })
})
