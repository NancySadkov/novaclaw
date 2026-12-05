import type { ServerConnection } from "@/context/server"
import { authTokenFromCredentials } from "@/utils/server"


export type DirectoryChannel = "query" | "header"

export interface InstanceFault {
  readonly method: string
  readonly route: string
  readonly status: number
  readonly message: string
  readonly kind: string | undefined
  readonly text: string
}

export class InstanceFetchError extends Error {
  readonly method: string
  readonly route: string
  readonly status: number
  readonly kind: string | undefined
  readonly text: string

  constructor(fault: InstanceFault) {
    super(fault.message)
    this.name = "InstanceFetchError"
    this.method = fault.method
    this.route = fault.route
    this.status = fault.status
    this.kind = fault.kind
    this.text = fault.text
  }
}

export type InstanceSend = (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>

export interface InstanceRequest {
  readonly method?: string
  readonly route: string
  readonly body?: unknown
  readonly rawBody?: BodyInit
  readonly directory?: string
  readonly directoryVia?: DirectoryChannel
  readonly query?: Record<string, string | undefined>
  readonly headers?: Record<string, string>
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  readonly fetch?: InstanceSend
  readonly fault?: (fault: InstanceFault) => Error
}

const FAULT_TEXT_LIMIT = 500

function requestAbort(request: InstanceRequest) {
  if (request.timeoutMs === undefined) return { signal: request.signal, clear: () => undefined }

  const controller = new AbortController()
  const relay = () => controller.abort(request.signal?.reason)
  if (request.signal?.aborted) relay()
  if (!request.signal?.aborted) request.signal?.addEventListener("abort", relay, { once: true })
  const timer = setTimeout(
    () => controller.abort(new DOMException("Instance request timed out", "TimeoutError")),
    request.timeoutMs,
  )
  return {
    signal: controller.signal,
    clear: () => {
      clearTimeout(timer)
      request.signal?.removeEventListener("abort", relay)
    },
  }
}

const trailingSlash = (url: string) => (url.endsWith("/") ? url : `${url}/`)

export function instanceUrl(
  server: ServerConnection.HttpBase,
  route: string,
  query?: Record<string, string | undefined>,
): URL {
  const url = new URL(route, trailingSlash(server.url))
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, value)
  }
  return url
}

export function instanceHeaders(
  server: ServerConnection.HttpBase,
  extra?: Record<string, string>,
): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(server.password
      ? { Authorization: `Basic ${authTokenFromCredentials({ username: server.username, password: server.password })}` }
      : {}),
    ...extra,
  }
}

function statusLine(method: string, route: string, status: number, text: string) {
  if (!text) return `${method} ${route} failed: ${status}`
  const body = text.length > FAULT_TEXT_LIMIT ? `${text.slice(0, FAULT_TEXT_LIMIT)}…` : text
  return `${method} ${route} failed: ${status} ${body}`
}

export function decodeFault(input: { method: string; route: string; status: number; text: string }): InstanceFault {
  let message: string | undefined
  let kind: string | undefined
  if (input.text) {
    try {
      const parsed: unknown = JSON.parse(input.text)
      if (parsed !== null && typeof parsed === "object") {
        const body = parsed as { message?: unknown; kind?: unknown; data?: unknown }
        if (typeof body.message === "string" && body.message.trim()) message = body.message
        else if (body.data !== null && typeof body.data === "object") {
          const nested = (body.data as { message?: unknown }).message
          if (typeof nested === "string" && nested.trim()) message = nested
        }
        if (typeof body.kind === "string" && body.kind) kind = body.kind
      }
    } catch {
      // Not JSON — an HTML error page from a proxy, or plain text. The raw body is all there is,
      // and the status line below still carries it.
    }
  }
  return {
    method: input.method,
    route: input.route,
    status: input.status,
    kind,
    message: message ?? statusLine(input.method, input.route, input.status, input.text),
    text: input.text,
  }
}

export async function instanceFetchResponse<T>(
  server: ServerConnection.HttpBase,
  request: InstanceRequest,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const method = request.method ?? "GET"
  const via = request.directoryVia ?? "query"
  const routed = request.directory !== undefined
  const send: InstanceSend = request.fetch ?? ((...args) => globalThis.fetch(...args))
  const abort = requestAbort(request)
  if (request.body !== undefined && request.rawBody !== undefined)
    throw new Error("An instance request cannot carry both JSON and raw bodies")

  const url = instanceUrl(server, request.route, {
    ...(routed && via === "query" ? { directory: request.directory } : {}),
    ...request.query,
  })
  const headers = instanceHeaders(server, {
    ...(routed && via === "header"
      ? { "x-novaclaw-directory": encodeURIComponent(request.directory as string) }
      : {}),
    ...request.headers,
  })

  try {
    const res = await send(url, {
      method,
      headers,
      ...(abort.signal === undefined ? {} : { signal: abort.signal }),
      ...(request.rawBody !== undefined
        ? { body: request.rawBody }
        : request.body === undefined
          ? {}
          : { body: JSON.stringify(request.body) }),
    })

    if (!res.ok) {
      const fault = decodeFault({
        method,
        route: request.route,
        status: res.status,
        text: await res.text().catch(() => ""),
      })
      throw request.fault ? request.fault(fault) : new InstanceFetchError(fault)
    }

    return await read(res)
  } finally {
    abort.clear()
  }
}

export async function instanceFetch<T>(server: ServerConnection.HttpBase, request: InstanceRequest): Promise<T> {
  const method = request.method ?? "GET"
  return instanceFetchResponse(server, request, async (res) => {
    if (res.status === 204 || res.status === 205) return undefined as T
    const text = await res.text()
    if (!text) {
      throw new InstanceFetchError({
        method,
        route: request.route,
        status: res.status,
        kind: undefined,
        message: `${method} ${request.route} answered ${res.status} with an empty body`,
        text: "",
      })
    }
    try {
      return JSON.parse(text) as T
    } catch {
      throw new InstanceFetchError({
        method,
        route: request.route,
        status: res.status,
        kind: undefined,
        message: statusLine(method, request.route, res.status, text).replace(" failed: ", " answered non-JSON: "),
        text,
      })
    }
  })
}

export async function instanceLocated<T>(server: ServerConnection.HttpBase, request: InstanceRequest): Promise<T> {
  const method = request.method ?? "GET"
  const answer = await instanceFetch<unknown>(server, request)
  if (typeof answer === "object" && answer !== null && "location" in answer && "data" in answer)
    return (answer as { data: T }).data
  throw new InstanceFetchError({
    method,
    route: request.route,
    status: 200,
    kind: undefined,
    message: `${method} ${request.route} answered without its location and data. The instance may be running a different version.`,
    text: JSON.stringify(answer ?? null).slice(0, FAULT_TEXT_LIMIT),
  })
}

export async function instanceFetchList<T>(
  server: ServerConnection.HttpBase,
  request: InstanceRequest,
  what: string,
): Promise<T[]> {
  const value = await instanceFetch<unknown>(server, request)
  if (Array.isArray(value)) return value as T[]
  console.warn(
    `${request.route} answered ${value === null ? "null" : typeof value}, not a list of ${what} — ` +
      `showing none. The instance may be running a different version.`,
  )
  return []
}
