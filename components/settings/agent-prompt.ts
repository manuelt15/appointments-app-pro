/**
 * The prompt a person copies into their agent (Claude Code, Cursor, Codex,
 * any agent that can run commands) so the agent sets the MCP server up.
 *
 * It is plain text on purpose: it is meant to be pasted as is. The prose comes
 * from the dictionaries (`settings.agentPrompt.*`) in the language of the
 * session. The `.mcp.json` block, the variable names, the commands and the
 * paths stay here, untranslated: a translated JSON breaks the copy and paste.
 *
 * The only variable part besides the language is the address of this app, so
 * the agent never has to guess where to point the server.
 */
import { t } from '@/lib/i18n/translate'
import type { Locale } from '@/lib/i18n/locales'
import { MCP_SERVER_NAME } from '@/lib/mcp/server-name'

/** `.mcp.json` exactly as the agent has to write it, in any language. */
function mcpConfig(origin: string): string {
  return `{
  "mcpServers": {
    "${MCP_SERVER_NAME}": {
      "command": "node",
      "args": ["./mcp/dist/index.js"],
      "env": {
        "MCP_API_URL": "${origin}",
        "MCP_API_KEY": "PASTE_THE_API_KEY_HERE"
      }
    }
  }
}`
}

export function agentPrompt(locale: Locale, origin: string): string {
  const prose = (key: string) => t(locale, key, { origin })

  return `${prose('settings.agentPrompt.intro')}

1. ${prose('settings.agentPrompt.step1')}

${mcpConfig(origin)}

${prose('settings.agentPrompt.urlNote')}

2. ${prose('settings.agentPrompt.step2')}

3. ${prose('settings.agentPrompt.step3')}

   cd mcp && npm ci && npm run build

4. ${prose('settings.agentPrompt.step4')}

5. ${prose('settings.agentPrompt.step5')}

6. ${prose('settings.agentPrompt.step6')}

${prose('settings.agentPrompt.closing')}`
}
