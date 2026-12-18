import { Presence } from "@novaclaw/core/presence"
import { killTree, killTreeSync } from "@novaclaw/core/util/kill-tree"
import { errorChain } from "@novaclaw/core/util/error"
import { ProcessCommit } from "@novaclaw/core/util/process-commit"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import type { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { AbsolutePath } from "@novaclaw/core/schema"
import type { Location } from "@novaclaw/core/location"
import childProcess from "node:child_process"
import type { Readable } from "node:stream"
import * as ProtocolWrite from "./protocol-write"
import { SessionWorkerFraming } from "./protocol-framing"
import { ToolDeadline } from "@novaclaw/core/tool-deadline"
import { ProcessProbe } from "./process-probe"
import { ReapRecord } from "./reap-record"

export type Outcome =
  | { readonly type: "settled" }
  | { readonly type: "yielded" }
  | { readonly type: "failed"; readonly classification: string; readonly detail?: string }
  | { readonly type: "start-timeout" }
  | {
      readonly type: "heartbeat-timeout"
      readonly silenceMs: number
      readonly limitMs: number
      readonly lastHeard: string
      readonly lastHeardAgoMs: number
      readonly worstBeatGapMs: number
      readonly loopSilent?: boolean
      readonly evidence?: string
    }
  | { readonly type: "command-launch-timeout"; readonly callID: string; readonly limitMs: number }
  /**
   * 🔴 `heldBytes` + `metric`, NOT `rssBytes` — and the rename IS the fix, not cosmetics.
   *
   * This bound used to be evaluated against the worker's own `process.memoryUsage.rss()`, a number the
   * operating system may shrink at will. Measured 2026-09-28 on a live instance: a worker held
   * **6.32 GB of commit at 18.5 MB of working set** and this ceiling never fired, because 18.5 MB is
   * 31× under it. The reading is now taken from OUTSIDE, by `ProcessCommit` (see
   * `core/src/util/process-commit.ts`), and `metric` rides with it because "6.3 GB" means commit on
   * Windows and resident on Linux — one name for both would be a lie in one direction.
   */
  | {
      readonly type: "memory-limit"
      readonly heldBytes: number
      readonly limitBytes: number
      readonly metric: "commit" | "rss"
    }
  | { readonly type: "protocol-error"; readonly detail: string }
  | { readonly type: "stale-message" }
  | { readonly type: "exited"; readonly code: number }
  | { readonly type: "signaled"; readonly signal: NodeJS.Signals }
  | { readonly type: "interrupted" }

export interface Input {
  readonly command: readonly string[]
  readonly lease: SessionExecutionAttempt.Lease
  readonly directory: string
  readonly workspaceID?: Location.Ref["workspaceID"]
  readonly force: boolean
  readonly env?: Record<string, string | undefined>
  readonly startupTimeoutMs?: number
  readonly heartbeatTimeoutMs?: number
  readonly commandLaunchTimeoutMs?: number
  readonly interruptGraceMs?: number
  readonly cleanupTimeoutMs?: number
  readonly memoryLimitBytes?: number
  readonly reapRecordFile?: string
  readonly stallRecordFile?: string
  readonly onMessage?: (message: SessionWorkerProtocol.WorkerMessage) => void
  readonly onConfigChanged?: (domains: readonly string[]) => void
  readonly onHeartbeat?: (
    message: Extract<SessionWorkerProtocol.WorkerMessage, { readonly type: "heartbeat" }>,
    signal: AbortSignal,
  ) => Promise<void>
  readonly onPublishEvent?: (
    message: Extract<SessionWorkerProtocol.WorkerMessage, { readonly type: "publish-event" }>,
    signal: AbortSignal,
  ) => Promise<Extract<SessionWorkerProtocol.HostMessage, { readonly type: "event-published" | "event-rejected" }>>
  readonly onDeviceRequest?: (
    message: Extract<
      SessionWorkerProtocol.WorkerMessage,
      {
        readonly type:
          | "device-admit"
          | "device-release"
          | "device-await-revocation"
          | "device-slice-held"
          | "device-refresh"
          | "device-report"
      }
    >,
    signal: AbortSignal,
  ) => Promise<
    Extract<
      SessionWorkerProtocol.HostMessage,
      {
        readonly type:
          | "device-admitted"
          | "device-released"
          | "device-revoked"
          | "device-slice-held-result"
          | "device-refreshed"
          | "device-reported"
          | "device-rejected"
      }
    >
  >
  readonly onInteractionRequest?: (
    message: Extract<
      SessionWorkerProtocol.WorkerMessage,
      { readonly type: "access-check" | "colleague-request" | "project-request" }
    >,
    signal: AbortSignal,
  ) => Promise<
    Extract<
      SessionWorkerProtocol.HostMessage,
      {
        readonly type: "access-result" | "colleague-result" | "project-result"
      }
    >
  >
  readonly onLocalModelRequest?: (
    message: Extract<SessionWorkerProtocol.WorkerMessage, { readonly type: "local-model-request" }>,
    signal: AbortSignal,
  ) => Promise<Extract<SessionWorkerProtocol.HostMessage, { readonly type: "local-model-result" }>>
  readonly onDriveStateRequest?: (
    message: Extract<SessionWorkerProtocol.WorkerMessage, { readonly type: "drive-state-request" }>,
    signal: AbortSignal,
  ) => Promise<Extract<SessionWorkerProtocol.HostMessage, { readonly type: "drive-state-result" }>>
  readonly onLinkRequest?: (
    message: Extract<SessionWorkerProtocol.WorkerMessage, { readonly type: "link-request" }>,
    signal: AbortSignal,
  ) => Promise<Extract<SessionWorkerProtocol.HostMessage, { readonly type: "link-result" }>>
  readonly onExecutionRequest?: (
    message: SessionWorkerProtocol.ExecutionRequest,
    signal: AbortSignal,
  ) => Promise<Extract<SessionWorkerProtocol.HostMessage, { readonly type: "execution-result" }>>
  readonly onExit?: (outcome: Outcome) => Promise<void>
}

export const HEARTBEAT_TIMEOUT_MS = (() => {
  const configured = Number(process.env.NOVACLAW_HEARTBEAT_TIMEOUT_MS ?? "")
  return Number.isFinite(configured) && configured > 0 ? configured : 240_000
})()

export const heartbeatBoundFromEnvironment = (): number => {
  const configured = Number(process.env.NOVACLAW_HEARTBEAT_TIMEOUT_MS ?? "")
  return Number.isFinite(configured) && configured > 0 ? configured : HEARTBEAT_TIMEOUT_MS
}

export const STALE_REPORT_TIMEOUT_MS = 30_000

export const LOOP_SILENCE_MS = 60_000

export const REAP_PROBE_TIMEOUT_MS = 7_000

export interface Handle {
  readonly pid: number
  readonly result: Promise<Outcome>
  readonly interrupt: () => Promise<Outcome>
  readonly send: (message: SessionWorkerProtocol.HostMessage) => void
}

const STARTUP_TIMEOUT_MS = 15_000
const INTERRUPT_GRACE_MS = 2_000
const CLEANUP_TIMEOUT_MS = 2_000
const MONITOR_INTERVAL_MS = 100
const MEMORY_SAMPLE_INTERVAL_MS = 5_000
const activePIDs = new Set<number>()

export const activeWorkerCount = () => activePIDs.size

let reaperInstalled = false

export const reapActiveWorkers = () => {
  for (const pid of activePIDs) killTreeSync(pid)
  activePIDs.clear()
}

const installReaper = () => {
  if (reaperInstalled) return
  reaperInstalled = true
  process.once("exit", reapActiveWorkers)
}

type RPCMessage = Exclude<
  Extract<SessionWorkerProtocol.WorkerMessage, { readonly requestID: string }>,
  { readonly type: "rpc-cancel" }
>

const ORDERED_RPC = {
  "publish-event": true,
  "execution-advance": true,
  "execution-cooperate": true,
  "execution-tool-dispatched": true,
  "execution-tool-settled": true,
  "execution-provider-started": true,
  "execution-provider-tool-protocol": true,
  "execution-provider-settled": true,
  "execution-provider-recovery": true,
  "execution-served-by": true,
  "execution-context-updated": true,
  "access-check": false,
  "colleague-request": false,
  "project-request": false,
  "device-admit": false,
  "device-release": false,
  "device-await-revocation": false,
  "device-slice-held": false,
  "device-refresh": false,
  "device-report": false,
  "local-model-request": false,
  "drive-state-request": true,
  "link-request": false,
} satisfies Record<RPCMessage["type"], boolean>

export const REJECTION_REPLY = {
  "publish-event": "event-rejected",
  "device-admit": "device-rejected",
  "device-release": "device-rejected",
  "device-await-revocation": "device-rejected",
  "device-slice-held": "device-rejected",
  "device-refresh": "device-rejected",
  "device-report": "device-rejected",
  "access-check": "named-failure",
  "colleague-request": "named-failure",
  "project-request": "named-failure",
  "local-model-request": "named-failure",
  "drive-state-request": "named-failure",
  "link-request": "named-failure",
  "execution-advance": "named-failure",
  "execution-cooperate": "named-failure",
  "execution-tool-dispatched": "named-failure",
  "execution-tool-settled": "named-failure",
  "execution-provider-started": "named-failure",
  "execution-provider-tool-protocol": "named-failure",
  "execution-provider-settled": "named-failure",
  "execution-provider-recovery": "named-failure",
  "execution-served-by": "named-failure",
  "execution-context-updated": "named-failure",
} satisfies Record<RPCMessage["type"], "event-rejected" | "device-rejected" | "named-failure">

export function spawn(input: Input): Handle {
  if (input.command.length === 0) throw new Error("Session worker command is empty")
  const reading = Presence.read(input.directory)
  if (reading.answer === "absent")
    throw new Error(
      `Session working folder no longer exists: ${input.directory} — the session cannot run until it is restored or the session is pointed at another folder.`,
    )
  if (reading.answer === "unreadable")
    throw new Error(
      `${Presence.couldNotRead(input.directory, reading)}. The session cannot start until I can read that ` +
        `folder — check its permissions, or whether the drive or network share it lives on is still connected.`,
    )
  const child = childProcess.spawn(input.command[0]!, input.command.slice(1), {
    cwd: input.directory,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...input.env } as Record<string, string>,
    windowsHide: true,
  })
  if (child.pid === undefined || child.stdin === null || child.stdout === null || child.stderr === null)
    throw new Error("Session worker process did not expose its control pipes")
  const childPID = child.pid
  activePIDs.add(childPID)
  installReaper()
  const startedAt = Date.now()
  let ready = false
  let lastHeartbeatAt = startedAt
  let lastHeard = "nothing yet"
  let lastHeardAt = startedAt
  let lastMarkerAt = startedAt
  let markerSeen = false
  const stderrTail = ReapRecord.tail()
  let staleProbe: Promise<ProcessProbe.Reading | undefined> | undefined
  let reaping = false
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk: string) => {
    const forwarded = stderrTail.push(chunk)
    if (forwarded !== "") process.stderr.write(forwarded)
    if (!chunk.includes("[beat-probe]")) return
    lastMarkerAt = Date.now()
    markerSeen = true
  })
  let worstBeatGapMs = 0
  let staleReported = false
  const commandLaunchPending = new Map<string, number>()
  let done = false
  let interruptRequested = false
  let monitor: ReturnType<typeof setInterval> | undefined
  let resolveResult!: (outcome: Outcome) => void
  let rpcTail = Promise.resolve()
  const rpcInFlight = new Set<Promise<void>>()
  const lifetime = new AbortController()
  const requestControllers = new Map<string, AbortController>()
  const cancelledRequests = new Set<string>()
  const signalFor = (requestID: string): AbortSignal => {
    const controller = new AbortController()
    requestControllers.set(requestID, controller)
    if (lifetime.signal.aborted) controller.abort()
    else lifetime.signal.addEventListener("abort", () => controller.abort(), { once: true })
    return controller.signal
  }
  const result = new Promise<Outcome>((resolve) => {
    resolveResult = resolve
  })

  const finish = (outcome: Outcome) => {
    if (done) return
    done = true
    activePIDs.delete(childPID)
    lifetime.abort()
    if (monitor) clearInterval(monitor)
    const cleanup = Promise.all([
      killTree(childPID),
      Promise.resolve().then(() => input.onExit?.(outcome)),
      Promise.allSettled([...rpcInFlight]),
    ])
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<void>((resolve) => {
      deadlineTimer = setTimeout(resolve, input.cleanupTimeoutMs ?? CLEANUP_TIMEOUT_MS)
    })
    void Promise.race([cleanup.catch(() => undefined), deadline]).then(() => {
      if (deadlineTimer) clearTimeout(deadlineTimer)
      resolveResult(outcome)
    })
  }

  const send = (message: SessionWorkerProtocol.HostMessage) => {
    if (done) return
    if (!SessionWorkerProtocol.owns(input.lease, message)) {
      finish({ type: "protocol-error", detail: "host attempted to send a stale worker message" })
      return
    }
    ProtocolWrite.write(child.stdin, SessionWorkerFraming.encode(SessionWorkerProtocol.encodeLine(message)), (error) =>
      finish({ type: "protocol-error", detail: `failed to write worker message: ${errorChain(error)}` }),
    )
  }

  ProtocolWrite.observeErrors(child.stdin, (error) =>
    finish({ type: "protocol-error", detail: `worker input pipe failed: ${errorChain(error)}` }),
  )

  const dispatchRPC = (message: RPCMessage, run: () => Promise<SessionWorkerProtocol.HostMessage>) => {
    const settle = async () => {
      if (done || cancelledRequests.has(message.requestID)) return
      const reply = await run()
      if (cancelledRequests.has(message.requestID)) return
      if (!("requestID" in reply) || reply.requestID !== message.requestID) {
        finish({ type: "protocol-error", detail: "RPC reply request id does not match" })
        return
      }
      send(reply)
    }
    const pending = (ORDERED_RPC[message.type] ? rpcTail.then(settle) : settle()).catch((error: unknown) => {
      if (cancelledRequests.has(message.requestID)) return
      const reason = errorChain(error)
      const shape = REJECTION_REPLY[message.type]
      if (shape !== "named-failure") {
        send({
          version: SessionWorkerProtocol.VERSION,
          type: shape,
          sessionID: input.lease.sessionID,
          attemptID: input.lease.attemptID,
          generation: input.lease.generation,
          requestID: message.requestID,
          error: reason,
        })
        return
      }
      finish({ type: "protocol-error", detail: `worker RPC ${message.type} failed: ${reason}` })
    })
    if (ORDERED_RPC[message.type]) rpcTail = pending
    rpcInFlight.add(pending)
    void pending.finally(() => {
      rpcInFlight.delete(pending)
      requestControllers.delete(message.requestID)
      cancelledRequests.delete(message.requestID)
    })
  }

  const accept = (message: SessionWorkerProtocol.WorkerMessage) => {
    if (done) return
    if (!SessionWorkerProtocol.owns(input.lease, message)) {
      finish({ type: "stale-message" })
      return
    }
    input.onMessage?.(message)
    if (message.type !== "heartbeat") {
      lastHeard = message.type
      lastHeardAt = Date.now()
    }
    switch (message.type) {
      case "rpc-cancel": {
        const controller = requestControllers.get(message.requestID)
        if (controller === undefined) return
        cancelledRequests.add(message.requestID)
        controller.abort()
        return
      }
      case "ready":
        ready = true
        lastHeartbeatAt = Date.now()
        return
      case "heartbeat":
        if (!ready) {
          finish({ type: "protocol-error", detail: "heartbeat arrived before ready" })
          return
        }
        const beatGapMs = Date.now() - lastHeartbeatAt
        if (beatGapMs > worstBeatGapMs) worstBeatGapMs = beatGapMs
        lastHeartbeatAt = Date.now()
        if (input.onHeartbeat) void input.onHeartbeat(message, lifetime.signal).catch(() => undefined)
        return
      case "config-changed":
        input.onConfigChanged?.(message.domains)
        return
      case "settled":
        finish({ type: "settled" })
        return
      case "yielded":
        finish({ type: "yielded" })
        return
      case "failed":
        finish({
          type: "failed",
          classification: message.classification,
          ...(message.detail === undefined ? {} : { detail: message.detail }),
        })
        return
      case "publish-event": {
        if (!ready) {
          finish({ type: "protocol-error", detail: "event publication arrived before ready" })
          return
        }
        const publish = input.onPublishEvent
        if (!publish) {
          send({
            version: SessionWorkerProtocol.VERSION,
            type: "event-rejected",
            sessionID: input.lease.sessionID,
            attemptID: input.lease.attemptID,
            generation: input.lease.generation,
            requestID: message.requestID,
            error: "event publication is unavailable",
          })
          return
        }
        dispatchRPC(message, async () => {
          const reply = await publish(message, signalFor(message.requestID))
          return reply
        })
        return
      }
      case "device-admit":
      case "device-release":
      case "device-await-revocation":
      case "device-slice-held":
      case "device-refresh":
      case "device-report": {
        if (!ready) {
          finish({ type: "protocol-error", detail: "device request arrived before ready" })
          return
        }
        const request = input.onDeviceRequest
        if (!request) {
          send({
            version: SessionWorkerProtocol.VERSION,
            type: "device-rejected",
            sessionID: input.lease.sessionID,
            attemptID: input.lease.attemptID,
            generation: input.lease.generation,
            requestID: message.requestID,
            error: "device arbitration is unavailable",
          })
          return
        }
        dispatchRPC(message, () => request(message, signalFor(message.requestID)))
        return
      }
      case "access-check":
      case "colleague-request":
      case "project-request": {
        if (!ready) {
          finish({ type: "protocol-error", detail: "interaction request arrived before ready" })
          return
        }
        const request = input.onInteractionRequest
        if (!request) {
          send(
            message.type === "project-request"
              ? { version: SessionWorkerProtocol.VERSION, type: "project-result", sessionID: input.lease.sessionID,
                attemptID: input.lease.attemptID, generation: input.lease.generation, requestID: message.requestID, outcome: "rejected" }
              : message.type === "colleague-request"
              ? {
                  version: SessionWorkerProtocol.VERSION,
                  type: "colleague-result",
                  sessionID: input.lease.sessionID,
                  attemptID: input.lease.attemptID,
                  generation: input.lease.generation,
                  requestID: message.requestID,
                  outcome: "rejected",
                }
              : {
                  version: SessionWorkerProtocol.VERSION,
                  type: "access-result",
                  sessionID: input.lease.sessionID,
                  attemptID: input.lease.attemptID,
                  generation: input.lease.generation,
                  requestID: message.requestID,
                  outcome: "rejected",
                },
          )
          return
        }
        dispatchRPC(message, () => request(message, signalFor(message.requestID)))
        return
      }
      case "local-model-request": {
        if (!ready) {
          finish({ type: "protocol-error", detail: "local-model request arrived before ready" })
          return
        }
        const request = input.onLocalModelRequest
        if (!request) {
          send({
            version: SessionWorkerProtocol.VERSION,
            type: "local-model-result",
            sessionID: input.lease.sessionID,
            attemptID: input.lease.attemptID,
            generation: input.lease.generation,
            requestID: message.requestID,
            outcome: "rejected",
            reason: "the managed local model is host-only and this host exposes no local-model bridge",
          })
          return
        }
        dispatchRPC(message, () => request(message, signalFor(message.requestID)))
        return
      }
      case "drive-state-request": {
        if (!ready) {
          finish({ type: "protocol-error", detail: "drive-state request arrived before ready" })
          return
        }
        const request = input.onDriveStateRequest
        if (!request) {
          send({
            version: SessionWorkerProtocol.VERSION,
            type: "drive-state-result",
            sessionID: input.lease.sessionID,
            attemptID: input.lease.attemptID,
            generation: input.lease.generation,
            requestID: message.requestID,
            outcome: "rejected",
            reason: "drive state is host-only and this host exposes no drive-state bridge",
          })
          return
        }
        dispatchRPC(message, () => request(message, signalFor(message.requestID)))
        return
      }
      case "link-request": {
        if (!ready) {
          finish({ type: "protocol-error", detail: "link request arrived before ready" })
          return
        }
        const request = input.onLinkRequest
        if (!request) {
          send({
            version: SessionWorkerProtocol.VERSION,
            type: "link-result",
            sessionID: input.lease.sessionID,
            attemptID: input.lease.attemptID,
            generation: input.lease.generation,
            requestID: message.requestID,
            outcome: "rejected",
            reason: "devices are reached through the host and this host exposes no device link",
          })
          return
        }
        dispatchRPC(message, () => request(message, signalFor(message.requestID)))
        return
      }
      case "execution-advance":
      case "execution-cooperate":
      case "execution-tool-dispatched":
      case "execution-tool-settled":
      case "execution-provider-started":
      case "execution-provider-tool-protocol":
      case "execution-provider-settled":
      case "execution-provider-recovery":
      case "execution-served-by":
      case "execution-context-updated": {
        if (!ready) {
          finish({ type: "protocol-error", detail: "execution request arrived before ready" })
          return
        }
        const request = input.onExecutionRequest
        if (!request) {
          send({
            version: SessionWorkerProtocol.VERSION,
            type: "execution-result",
            sessionID: input.lease.sessionID,
            attemptID: input.lease.attemptID,
            generation: input.lease.generation,
            requestID: message.requestID,
            outcome: "rejected",
            error: "execution checkpoint service is unavailable",
          })
          return
        }
        if (message.type === "execution-tool-dispatched" && message.name === "bash")
          commandLaunchPending.set(message.callID, Date.now())
        if (message.type === "execution-tool-settled") commandLaunchPending.delete(message.callID)
        dispatchRPC(message, async () => {
          const reply = await request(message, signalFor(message.requestID))
          return reply
        })
        return
      }
    }
  }

  void readLines(child.stdout, (line) => {
    const decoded = SessionWorkerProtocol.decodeWorkerLine(line)
    if (!decoded.ok) {
      finish({ type: "protocol-error", detail: decoded.error })
      return
    }
    accept(decoded.message)
  }).catch((error) =>
    finish({
      type: "protocol-error",
      detail: `failed to read worker output: ${errorChain(error)}`,
    }),
  )

  child.once("exit", (code, signal) => {
    if (!done)
      finish(
        interruptRequested
          ? { type: "interrupted" }
          : signal
            ? { type: "signaled", signal }
            : { type: "exited", code: code ?? 1 },
      )
  })

  const startupTimeoutMs = input.startupTimeoutMs ?? STARTUP_TIMEOUT_MS
  const heartbeatTimeoutMs = input.heartbeatTimeoutMs ?? HEARTBEAT_TIMEOUT_MS
  const commandLaunchTimeoutMs = input.commandLaunchTimeoutMs ?? ToolDeadline.COMMAND_LAUNCH_TIMEOUT_MS
  let memorySampleAt = 0
  let memorySampleInFlight = false
  const enforceMemoryLimit = (limitBytes: number | undefined) => {
    if (limitBytes === undefined || done || interruptRequested || !ready) return
    const now = Date.now()
    if (memorySampleInFlight || now - memorySampleAt < MEMORY_SAMPLE_INTERVAL_MS) return
    memorySampleAt = now
    memorySampleInFlight = true
    void ProcessCommit.read(childPID)
      .then((reading) => {
        if (reading === undefined || done) return
        if (reading.bytes > limitBytes)
          finish({ type: "memory-limit", heldBytes: reading.bytes, limitBytes, metric: reading.metric })
      })
      .catch(() => undefined)
      .finally(() => {
        memorySampleInFlight = false
      })
  }

  const reap = (outcome: Extract<Outcome, { readonly type: "heartbeat-timeout" }>) => {
    if (reaping || done) return
    reaping = true
    const timeout = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), REAP_PROBE_TIMEOUT_MS).unref?.())
    const probe = (pending: Promise<ProcessProbe.Reading | undefined> | undefined) =>
      Promise.race([pending ?? Promise.resolve(undefined), timeout]).catch(() => undefined)
    void Promise.all([probe(staleProbe), probe(ProcessProbe.read(childPID))]).then(async ([stale, reaped]) => {
      const entry: ReapRecord.Entry = {
        at: Date.now(),
        pid: childPID,
        sessionID: input.lease.sessionID,
        attemptID: input.lease.attemptID,
        generation: input.lease.generation,
        outcome: outcome.type,
        lastHeard: outcome.lastHeard,
        lastHeardAgoMs: outcome.lastHeardAgoMs,
        silenceMs: outcome.silenceMs,
        ...(stale === undefined ? {} : { stale }),
        ...(reaped === undefined ? {} : { reaped }),
        marks: stderrTail.marks(),
        tail: stderrTail.lines(),
        ...(input.stallRecordFile === undefined
          ? {}
          : { stalls: await ReapRecord.stallsFor(input.stallRecordFile, childPID) }),
      }
      const failure =
        input.reapRecordFile === undefined ? undefined : await ReapRecord.append(input.reapRecordFile, entry)
      finish({
        ...outcome,
        evidence: ReapRecord.summary(entry, ProcessProbe.describe(stale, reaped), input.reapRecordFile, failure),
      })
    })
  }

  monitor = setInterval(
    () => {
      if (interruptRequested || reaping) return
      const now = Date.now()
      void enforceMemoryLimit(input.memoryLimitBytes)
      if (!ready && now - startedAt > startupTimeoutMs) finish({ type: "start-timeout" })
      const livenessAt = markerSeen ? lastMarkerAt : lastHeartbeatAt
      const staleReportAtMs = Math.min(STALE_REPORT_TIMEOUT_MS, heartbeatTimeoutMs / 2)
      const stale = ready && now - livenessAt > staleReportAtMs
      if (!stale) staleProbe = undefined
      else if (staleProbe === undefined) staleProbe = ProcessProbe.read(childPID).catch(() => undefined)
      if (stale && !staleReported) {
        staleReported = true
        process.stderr.write(
          `[beat] pid=${childPID} stale=${now - livenessAt}ms lastHeard=${lastHeard} ` +
            `worstSurvivedGap=${worstBeatGapMs}ms\n`,
        )
      }
      if (ready && markerSeen && now - lastMarkerAt > LOOP_SILENCE_MS && now - lastHeartbeatAt > LOOP_SILENCE_MS)
        reap({
          type: "heartbeat-timeout",
          silenceMs: now - lastHeartbeatAt,
          limitMs: LOOP_SILENCE_MS,
          lastHeard,
          lastHeardAgoMs: now - lastHeardAt,
          worstBeatGapMs,
          loopSilent: true,
        })
      if (ready && !markerSeen && now - lastHeartbeatAt > heartbeatTimeoutMs)
        reap({
          type: "heartbeat-timeout",
          silenceMs: now - lastHeartbeatAt,
          limitMs: heartbeatTimeoutMs,
          lastHeard,
          lastHeardAgoMs: now - lastHeardAt,
          worstBeatGapMs,
        })
      for (const [callID, dispatchedAt] of commandLaunchPending) {
        if (now - dispatchedAt <= commandLaunchTimeoutMs || now - lastHeartbeatAt <= commandLaunchTimeoutMs) continue
        finish({ type: "command-launch-timeout", callID, limitMs: commandLaunchTimeoutMs })
        break
      }
    },
    Math.min(MONITOR_INTERVAL_MS, startupTimeoutMs),
  )
  monitor.unref?.()

  send({
    version: SessionWorkerProtocol.VERSION,
    type: "start",
    sessionID: input.lease.sessionID,
    attemptID: input.lease.attemptID,
    generation: input.lease.generation,
    location: {
      directory: AbsolutePath.make(input.directory),
      ...(input.workspaceID === undefined ? {} : { workspaceID: input.workspaceID }),
    },
    force: input.force,
  })

  const interrupt = async () => {
    if (done) return result
    interruptRequested = true
    send({
      version: SessionWorkerProtocol.VERSION,
      type: "interrupt",
      sessionID: input.lease.sessionID,
      attemptID: input.lease.attemptID,
      generation: input.lease.generation,
    })
    const grace = setTimeout(() => finish({ type: "interrupted" }), input.interruptGraceMs ?? INTERRUPT_GRACE_MS)
    grace.unref?.()
    const outcome = await result
    clearTimeout(grace)
    return outcome
  }

  return { pid: childPID, result, interrupt, send }
}

export async function readLines(stream: Readable, onLine: (line: string) => void) {
  for await (const line of SessionWorkerFraming.lines(stream)) onLine(line)
}
