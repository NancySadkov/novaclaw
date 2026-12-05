export * as StartupFaultServer from "./startup-fault-server"

import * as http from "node:http"
import { StartupFault } from "@novaclaw/schema/startup-fault"

export type Publication = {
  readonly url: string
  readonly stop: () => Promise<void>
}

export const TAIL_LINES = 12

export function ownLines(text: string): string[] {
  const harness = /^\s*\[(supervise|instance-job|lock|instance-lock)\]/i
  const parts = text.split(/\r?\n/)
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop()
  return parts.map((line) => line.replace(/\u001B\[[0-9;]*[A-Za-z]/g, "").trim()).filter((line) => !harness.test(line))
}

const isBlank = (line: string | undefined) => line === undefined || line.trim().length === 0

const trimBlankEdges = (lines: readonly string[]): string[] => {
  let start = 0
  let end = lines.length
  while (start < end && isBlank(lines[start])) start++
  while (end > start && isBlank(lines[end - 1])) end--
  return lines.slice(start, end)
}

export function faultFromLines(lines: readonly string[]): StartupFault.Fault | undefined {
  const trimmed = trimBlankEdges(lines)
  if (trimmed.length === 0) return undefined
  const separator = trimmed.findLastIndex(isBlank)
  const block =
    separator === -1
      ?
        trimmed.slice(-TAIL_LINES)
      :
        trimmed.slice(separator + 1).filter((line) => !isBlank(line)).slice(0, TAIL_LINES)
  const [message, ...rest] = block
  if (isBlank(message)) return undefined
  return rest.length === 0 ? { message } : { message, detail: rest.join("\n") }
}

export function tail(): { push(text: string): void; fault(): StartupFault.Fault | undefined } {
  let lines: string[] = []
  return {
    push: (text) => {
      lines = [...lines, ...ownLines(text)].slice(-(TAIL_LINES * 3))
    },
    fault: () => faultFromLines(lines),
  }
}

const crossOrigin = (request: http.IncomingMessage): Record<string, string> => ({
  "access-control-allow-origin": request.headers.origin ?? "*",
  vary: "origin",
})

export async function publish(input: {
  readonly hostname: string
  readonly port: number
  readonly fault: StartupFault.Fault
  readonly onNote?: (message: string) => void
  readonly signal?: AbortSignal
}): Promise<Publication | undefined> {
  if (input.signal?.aborted) return undefined
  const body = JSON.stringify(StartupFault.render(input.fault))
  const length = Buffer.byteLength(body)
  const server = http.createServer((request, response) => {
    const readable = crossOrigin(request)
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        ...readable,
        "access-control-allow-methods": "GET, HEAD, OPTIONS",
        "access-control-allow-headers": request.headers["access-control-request-headers"] ?? "*",
        "access-control-max-age": "60",
      })
      response.end()
      return
    }
    response.writeHead(StartupFault.STATUS, {
      ...readable,
      "access-control-expose-headers": StartupFault.HEADER,
      "content-type": "application/json; charset=utf-8",
      "content-length": String(length),
      "cache-control": "no-store",
      [StartupFault.HEADER]: "1",
    })
    response.end(request.method === "HEAD" ? undefined : body)
  })
  server.keepAliveTimeout = 5_000

  const bound = await new Promise<boolean>((resolve) => {
    server.once("error", (error) => {
      input.onNote?.(`cannot publish the startup fault on ${input.hostname}:${input.port}: ${String(error)}`)
      resolve(false)
    })
    server.once("listening", () => resolve(true))
    server.listen({ host: input.hostname, port: input.port })
  })
  if (!bound) {
    server.close()
    return undefined
  }

  let stopped = false
  const close = () =>
    new Promise<void>((resolve) => {
      if (stopped) return resolve()
      stopped = true
      server.closeAllConnections?.()
      server.close(() => resolve())
    })
  input.signal?.addEventListener(
    "abort",
    () => {
      void close()
    },
    { once: true },
  )
  return {
    url: `http://${input.hostname}:${input.port}`,
    stop: () => {
      input.signal?.removeEventListener("abort", close)
      return close()
    },
  }
}
