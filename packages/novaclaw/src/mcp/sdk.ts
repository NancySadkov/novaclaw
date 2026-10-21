export * as McpSdk from "./sdk"

export interface Modules {
  readonly client: typeof import("@modelcontextprotocol/sdk/client/index.js")
  readonly streamableHttp: typeof import("@modelcontextprotocol/sdk/client/streamableHttp.js")
  readonly sse: typeof import("@modelcontextprotocol/sdk/client/sse.js")
  readonly stdio: typeof import("@modelcontextprotocol/sdk/client/stdio.js")
}

let pending: Promise<Modules> | undefined

const importAll = async (): Promise<Modules> => {
  const clientModule = await import("@modelcontextprotocol/sdk/client/index.js")
  const streamableHttpModule = await import("@modelcontextprotocol/sdk/client/streamableHttp.js")
  const sseModule = await import("@modelcontextprotocol/sdk/client/sse.js")
  const stdioModule = await import("@modelcontextprotocol/sdk/client/stdio.js")
  return {
    client: clientModule,
    streamableHttp: streamableHttpModule,
    sse: sseModule,
    stdio: stdioModule,
  }
}

export const load = (): Promise<Modules> => (pending ??= importAll())
