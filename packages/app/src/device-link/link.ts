import type { DeviceLink } from "@novaclaw/core/device-link/device-link"

export type Capability = DeviceLink.Capability
export type DevicePlatformName = "desktop" | "browser" | "android" | "ios"

export interface Identity {
  readonly key: string
  readonly label: string
  readonly platform: DevicePlatformName
  readonly capabilities: readonly Capability[]
}

export interface Call {
  readonly type: "call"
  readonly id: string
  readonly capability: Capability
  readonly action: string
  readonly args: Readonly<Record<string, unknown>>
  readonly timeoutMs: number
  readonly agent: string
}

export interface Answer {
  readonly ok: boolean
  readonly output?: string
  readonly error?: string
  readonly name?: string
  readonly data?: string
  readonly exitCode?: number
}

export type Executor = (call: Call, signal: AbortSignal) => Promise<Answer>

export interface Activity {
  readonly id: string
  readonly agent: string
  readonly capability: Capability
  readonly action: string
  readonly what: string
  readonly startedAt: number
  readonly endedAt?: number
  readonly ok?: boolean
}

export interface State {
  readonly status: "off" | "connecting" | "connected" | "retrying"
  readonly deviceID?: string
  readonly enabled: readonly Capability[]
  readonly disclose: boolean
  readonly activity: readonly Activity[]
}

export interface Server {
  readonly url: string
  readonly username?: string
  readonly password?: string
}

type SocketLike = {
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: unknown) => void) | null
  onerror: ((event: unknown) => void) | null
}

export interface Options {
  readonly server: Server
  readonly identity: Identity
  readonly execute: Executor
  readonly onState: (state: State) => void
  readonly fetch?: typeof fetch
  readonly openSocket?: (url: string) => SocketLike
  readonly retryMs?: (attempt: number) => number
  readonly keepActivity?: number
}

const MAX_ACTIVITY = 20

export const describeCall = (call: Pick<Call, "action" | "args">): string => {
  const args = call.args
  if (call.action === "run") return String(args.command ?? "")
  if (call.action === "pick") return String(args.reason ?? "a file")
  if (call.action === "save") return String(args.name ?? "a file")
  return String(args.path ?? "")
}

export const authHeader = (server: Server): Record<string, string> =>
  server.password === undefined || server.password === ""
    ? {}
    : { authorization: "Basic " + btoa(`${server.username || "novaclaw"}:${server.password}`) }

export const socketURL = (server: Server, ticket: string): string => {
  const url = new URL("/api/device/connect", server.url)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  url.searchParams.set("ticket", ticket)
  return url.toString()
}

export const defaultRetry = (attempt: number) => Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5))

export function start(options: Options): { readonly stop: () => void; readonly state: () => State } {
  const fetcher = options.fetch ?? fetch
  const openSocket = options.openSocket ?? ((url: string) => new WebSocket(url) as unknown as SocketLike)
  const retry = options.retryMs ?? defaultRetry
  let state: State = { status: "connecting", enabled: [], disclose: false, activity: [] }
  let stopped = false
  let socket: SocketLike | undefined
  let attempt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const running = new Map<string, AbortController>()

  const set = (next: Partial<State>) => {
    state = { ...state, ...next }
    options.onState(state)
  }

  const record = (activity: Activity) => {
    const rest = state.activity.filter((entry) => entry.id !== activity.id)
    set({ activity: [activity, ...rest].slice(0, options.keepActivity ?? MAX_ACTIVITY) })
  }

  const reply = (id: string, answer: Answer) => {
    try {
      socket?.send(JSON.stringify({ type: "result", id, ...answer }))
    } catch {}
  }

  const handleCall = async (call: Call) => {
    const begun: Activity = {
      id: call.id,
      agent: call.agent,
      capability: call.capability,
      action: call.action,
      what: describeCall(call),
      startedAt: Date.now(),
    }
    record(begun)
    if (!state.enabled.includes(call.capability) || !options.identity.capabilities.includes(call.capability)) {
      record({ ...begun, endedAt: Date.now(), ok: false })
      reply(call.id, { ok: false, error: `${call.capability} is switched off on this device.` })
      return
    }
    const controller = new AbortController()
    running.set(call.id, controller)
    const answer = await options.execute(call, controller.signal).catch(
      (error: unknown): Answer => ({ ok: false, error: error instanceof Error ? error.message : String(error) }),
    )
    running.delete(call.id)
    record({ ...begun, endedAt: Date.now(), ok: answer.ok })
    if (!controller.signal.aborted) reply(call.id, answer)
  }

  const onFrame = (raw: unknown) => {
    let frame: Record<string, unknown>
    try {
      frame = JSON.parse(String(raw)) as Record<string, unknown>
    } catch {
      return
    }
    if (frame.type === "welcome") {
      attempt = 0
      set({
        status: "connected",
        deviceID: String(frame.deviceID),
        enabled: (frame.enabled as Capability[]) ?? [],
        disclose: frame.disclose === true,
      })
      return
    }
    if (frame.type === "consent") return set({ enabled: (frame.enabled as Capability[]) ?? [] })
    if (frame.type === "ping") {
      try {
        socket?.send(JSON.stringify({ type: "pong" }))
      } catch {}
      return
    }
    if (frame.type === "cancel") {
      running.get(String(frame.id))?.abort()
      running.delete(String(frame.id))
      return
    }
    if (frame.type === "call") void handleCall(frame as unknown as Call)
  }

  const scheduleRetry = () => {
    if (stopped) return
    for (const controller of running.values()) controller.abort()
    running.clear()
    set({ status: "retrying" })
    timer = setTimeout(connect, retry(attempt++))
  }

  const connect = async () => {
    if (stopped) return
    set({ status: state.status === "connected" ? "retrying" : state.status })
    const ticket = await fetcher(new URL("/api/device/connect-token", options.server.url), {
      method: "POST",
      headers: authHeader(options.server),
    })
      .then((response) => (response.ok ? (response.json() as Promise<{ ticket?: string }>) : undefined))
      .catch(() => undefined)
    if (stopped) return
    if (ticket?.ticket === undefined) return scheduleRetry()
    const opened = openSocket(socketURL(options.server, ticket.ticket))
    socket = opened
    opened.onopen = () => opened.send(JSON.stringify({ type: "hello", ...options.identity }))
    opened.onmessage = (event) => onFrame(event.data)
    opened.onerror = () => {}
    opened.onclose = () => {
      if (socket === opened) socket = undefined
      scheduleRetry()
    }
  }

  void connect()
  return {
    stop: () => {
      stopped = true
      if (timer !== undefined) clearTimeout(timer)
      for (const controller of running.values()) controller.abort()
      running.clear()
      const open = socket
      socket = undefined
      try {
        open?.close(1000, "client stopped lending this device")
      } catch {}
      set({ status: "off" })
    },
    state: () => state,
  }
}
