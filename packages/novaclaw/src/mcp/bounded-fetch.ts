
export const MCP_RESPONSE_CAP_BYTES = 8_000_000

export class McpResponseTooLarge extends Error {
  readonly url: string
  constructor(url: string, cap: number) {
    super(`MCP response from ${url} exceeded ${Math.round(cap / 1_000_000)} MB and was refused`)
    this.name = "McpResponseTooLarge"
    this.url = url
  }
}

type FetchLike = (url: URL | string, init?: RequestInit) => Promise<Response>

export function boundedMcpFetch(cap: number = MCP_RESPONSE_CAP_BYTES, inner: FetchLike = fetch): FetchLike {
  return async (url, init) => {
    const response = await inner(url, init)
    const contentType = response.headers.get("content-type") ?? ""
    if (contentType.includes("text/event-stream") || response.body === null) return response

    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > cap) {
        await reader.cancel().catch(() => undefined)
        throw new McpResponseTooLarge(String(url), cap)
      }
      chunks.push(value)
    }
    const body = new Uint8Array(total)
    let at = 0
    for (const chunk of chunks) {
      body.set(chunk, at)
      at += chunk.length
    }
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }
}
