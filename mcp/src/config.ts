// La clave de API viaja en cada petición: la URL base tiene que ser https. Solo
// se admite http en local, donde el tráfico no sale de la máquina.
const DEFAULT_API_URL = 'http://localhost:3000'

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'
}

function parseApiUrl(raw: string): URL {
  try {
    return new URL(raw)
  } catch {
    console.error(`MCP_API_URL is not a valid absolute URL: ${raw}`)
    process.exit(1)
  }
}

function readApiUrl(raw: string): string {
  const parsed = parseApiUrl(raw)

  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalHost(parsed.hostname))) {
    console.error('MCP_API_URL must use https:// (http:// is only allowed for localhost)')
    process.exit(1)
  }

  return raw
}

export const config = {
  apiUrl: readApiUrl(process.env.MCP_API_URL ?? DEFAULT_API_URL),
  apiKey: process.env.MCP_API_KEY ?? '',
}

if (!config.apiKey) {
  console.error('MCP_API_KEY environment variable is required')
  process.exit(1)
}
