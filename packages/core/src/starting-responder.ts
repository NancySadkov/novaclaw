export * as StartingResponder from "./starting-responder"

import * as http from "node:http"
import { StartupProgress } from "./startup-progress"

export interface Responder {
  readonly release: () => Promise<void>
}

const NONE: Responder = { release: async () => undefined }

const corsHeaders = (request: http.IncomingMessage): Record<string, string> => ({
  "access-control-allow-origin": typeof request.headers.origin === "string" ? request.headers.origin : "*",
  "access-control-allow-credentials": "true",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-expose-headers": StartupProgress.HEADER,
  vary: "origin",
})

export const handle = (request: http.IncomingMessage, response: http.ServerResponse): void => {
  if (request.method === "OPTIONS") {
    response.writeHead(204, corsHeaders(request))
    response.end()
    return
  }
  const body = JSON.stringify(StartupProgress.body())
  response.writeHead(StartupProgress.STATUS, {
    ...corsHeaders(request),
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(body)),
    "cache-control": "no-store",
    "retry-after": "1",
    connection: "close",
    [StartupProgress.HEADER]: "1",
  })
  response.end(request.method === "HEAD" ? undefined : body)
}

export const start = async (input: {
  readonly hostname: string
  readonly port: number
  readonly onNote?: (message: string) => void
}): Promise<Responder> => {
  if (!(input.port > 0)) return NONE
  const server = http.createServer(handle)
  server.keepAliveTimeout = 0
  const bound = await new Promise<boolean>((resolve) => {
    server.once("error", (error) => {
      input.onNote?.(`cannot answer as starting on ${input.hostname}:${input.port}: ${String(error)}`)
      resolve(false)
    })
    server.listen(input.port, input.hostname, () => resolve(true))
  })
  if (!bound) return NONE
  let released: Promise<void> | undefined
  return {
    release: () =>
      (released ??= new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })),
  }
}
