import { createElement } from 'react'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { renderInLocale } from '@/lib/i18n/test-locale'
import { ConnectAgentGuide } from '@/components/settings/ConnectAgentGuide'
import { agentPrompt } from '@/components/settings/agent-prompt'
import { MCP_SERVER_NAME } from './server-name'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const ORIGIN = 'https://app.example.com'

/** The JSON block alone: everything between the first and the last brace. */
function jsonBlock(prompt: string): string {
  return prompt.slice(prompt.indexOf('{'), prompt.lastIndexOf('}') + 1)
}

/** `lib/mcp/server-name.ts` is the only place the literal may live; it is not scanned. */
const SOURCE_OF_TRUTH = join('lib', 'mcp', 'server-name.ts')

/** Product code. Tests, docs and the local (gitignored) `.mcp.json` are out. */
const PRODUCT_DIRS = ['app', 'components', 'lib', join('mcp', 'src')]

function productFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return productFiles(path)
    if (!/\.tsx?$/.test(entry.name)) return []
    if (/\.test\.tsx?$/.test(entry.name)) return []
    return path === SOURCE_OF_TRUTH ? [] : [path]
  })
}

/**
 * A server name typed by hand: right after `mcpServers: {` or read as a
 * property (`mcpServers.turnos`). `[MCP_SERVER_NAME]:` and `${...}` do not
 * match, because the constant starts with `[` or `$`, never with a name.
 */
const HAND_WRITTEN_NAME = [
  /mcpServers["']?\s*:\s*\{\s*["']?([A-Za-z0-9_-]+)["']?\s*:/g,
  /mcpServers\??\.([A-Za-z0-9_-]+)/g,
]

function handWrittenNames(source: string): string[] {
  return HAND_WRITTEN_NAME.flatMap((pattern) =>
    [...source.matchAll(pattern)].map((match) => match[1])
  )
}

describe('MCP server name', () => {
  it('is still turnos, the name people already have in their .mcp.json', () => {
    expect(MCP_SERVER_NAME).toBe('turnos')
  })

  it.each(['es', 'en'] as const)('is the key of the prompt JSON in %s', (locale) => {
    const config = JSON.parse(jsonBlock(agentPrompt(locale, ORIGIN))) as {
      mcpServers: Record<string, unknown>
    }
    expect(Object.keys(config.mcpServers)).toEqual([MCP_SERVER_NAME])
  })

  it.each(['es', 'en'] as const)('is the key of the guide JSON in %s', (locale) => {
    const html = renderInLocale(locale, createElement(ConnectAgentGuide, { origin: ORIGIN }))
    const guideConfigs = [...html.matchAll(/<code>([\s\S]*?)<\/code>/g)]
      .map((match) =>
        match[1].replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&')
      )
      .flatMap((text) => {
        try {
          return [JSON.parse(text) as { mcpServers: Record<string, unknown> }]
        } catch {
          return []
        }
      })
    // The manual guide is the one that tells the reader to paste their key.
    const manual = guideConfigs.filter((config) => JSON.stringify(config).includes('paste-your-key-here'))
    expect(manual).toHaveLength(1)
    expect(Object.keys(manual[0].mcpServers)).toEqual([MCP_SERVER_NAME])
  })

  it('is never written by hand in product code', () => {
    const offenders = PRODUCT_DIRS.flatMap(productFiles).flatMap((file) =>
      handWrittenNames(readFileSync(file, 'utf8')).map((name) => `${file}: ${name}`)
    )
    expect(offenders).toEqual([])
  })
})
