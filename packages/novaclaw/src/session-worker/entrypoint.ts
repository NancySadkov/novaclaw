export * as SessionWorkerEntrypoint from "./entrypoint"

import { Effect } from "effect"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import type { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { SessionWorkerClient } from "./client"
import { SessionWorkerCapabilities } from "./capabilities"
import * as ProtocolWrite from "./protocol-write"
import { SessionWorkerFraming } from "./protocol-framing"

export interface Context {
  readonly lease: SessionExecutionAttempt.Lease
  readonly location: (typeof SessionWorkerProtocol.Start.Type)["location"]
  readonly force: boolean
  readonly signal: AbortSignal
  readonly capabilities: SessionWorkerCapabilities.Capabilities
  readonly registerCommandStop: (handler: (commandID: string, reason: string) => Promise<void>) => () => void
}

export interface Input {
  readonly drain: (context: Context) => Promise<void>
  readonly heartbeatIntervalMs?: number
  readonly classifyError?: (error: unknown) => { readonly classification: string; readonly detail?: string }
}

const identityOf = (start: typeof SessionWorkerProtocol.Start.Type) => ({
  version: SessionWorkerProtocol.VERSION,
  sessionID: start.sessionID,
  attemptID: start.attemptID,
  generation: start.generation,
})

export async function run(input: Input): Promise<"settled" | "yielded" | "interrupted" | "failed"> {
  const stderr = (...args: unknown[]) => console.error(...args)
  console.log = stderr
  console.info = stderr
  console.debug = stderr
  const iterator = SessionWorkerFraming.lines(process.stdin)[Symbol.asyncIterator]()
  const first = await iterator.next()
  if (first.done) throw new Error("session worker stdin closed before start")
  const decoded = SessionWorkerProtocol.decodeHostLine(first.value)
  if (!decoded.ok || decoded.message.type !== "start") throw new Error("session worker expected a valid start envelope")
  const start = decoded.message
  const lease = { ...identityOf(start), ownerID: `worker_${process.pid}` }
  const abort = new AbortController()
  let rejectProtocol!: (error: Error) => void
  const protocolFailure = new Promise<never>((_resolve, reject) => {
    rejectProtocol = reject
  })
  const rejectWrite = (error: unknown) =>
    rejectProtocol(error instanceof Error ? error : new Error("session worker protocol output failed"))
  ProtocolWrite.observeErrors(process.stdout, rejectWrite)
  const emit = (message: SessionWorkerProtocol.WorkerMessage) =>
    ProtocolWrite.write(
      process.stdout,
      SessionWorkerFraming.encode(SessionWorkerProtocol.encodeLine(message)),
      rejectWrite,
    )
  const client = SessionWorkerClient.make({ lease, send: emit })
  let yielded = false
  const capabilities = SessionWorkerCapabilities.make({
    lease,
    client,
    onYield: () => { yielded = true },
  })
  let commandStop: ((commandID: string, reason: string) => Promise<void>) | undefined

  const pump = async () => {
    for (;;) {
      const item = await iterator.next()
      if (item.done) throw new Error("session worker host connection closed")
      const next = SessionWorkerProtocol.decodeHostLine(item.value)
      if (!next.ok) throw new Error(next.error)
      if (!SessionWorkerProtocol.owns(lease, next.message))
        throw new Error("session worker received a stale host message")
      if (next.message.type === "interrupt") {
        abort.abort(new Error("session worker interrupted"))
        return
      }
      if (next.message.type === "stop-command") {
        const handler = commandStop
        if (!handler) throw new Error("session worker command stop handler is not ready")
        void handler(next.message.commandID, next.message.reason).catch((error) =>
          rejectProtocol(error instanceof Error ? error : new Error("command stop failed")),
        )
        continue
      }
      if (next.message.type === "config-changed") {
        void Effect.runPromise(ConfigStoreWrite.receive(next.message.domains)).catch(() => undefined)
        continue
      }
      if (next.message.type === "start") throw new Error("session worker received a second start envelope")
      if (!client.accept(next.message)) throw new Error(`unexpected host message: ${next.message.type}`)
    }
  }
  const stopPropagating = ConfigStoreWrite.propagateTo((domains) =>
    emit({ ...identityOf(start), type: "config-changed", domains: [...domains] }),
  )
  void pump().catch((error) => rejectProtocol(error instanceof Error ? error : new Error("worker protocol failed")))

  emit({ ...identityOf(start), type: "ready", workerPID: process.pid })
  const heartbeat = setInterval(
    () => emit({ ...identityOf(start), type: "heartbeat", at: Date.now() }),
    input.heartbeatIntervalMs ?? 1_000,
  )
  heartbeat.unref?.()
  const beatProbe =
    process.env.NOVACLAW_BEAT_PROBE !== "0"
      ? setInterval(() => {
          const at = Date.now()
          const usage = process.resourceUsage()
          process.stderr.write(
            `[beat-probe] pid=${process.pid} at=${at} lagMs=${worstLagMs} cpuMs=${Math.round(
              (usage.userCPUTime + usage.systemCPUTime) / 1_000,
            )} reads=${usage.fsRead} writes=${usage.fsWrite}\n`,
          )
          worstLagMs = 0
        }, 5_000)
      : undefined
  beatProbe?.unref?.()
  let worstLagMs = 0
  let lagExpectedAt = Date.now() + 100
  const lagProbe =
    process.env.NOVACLAW_BEAT_PROBE === "1"
      ? setInterval(() => {
          const drift = Date.now() - lagExpectedAt
          if (drift > worstLagMs) worstLagMs = drift
          lagExpectedAt = Date.now() + 100
        }, 100)
      : undefined
  lagProbe?.unref?.()

  try {
    await Promise.race([
      input.drain({
        lease,
        location: start.location,
        force: start.force,
        signal: abort.signal,
        capabilities,
        registerCommandStop: (handler) => {
          commandStop = handler
          return () => {
            if (commandStop === handler) commandStop = undefined
          }
        },
      }),
      protocolFailure,
    ])
    if (abort.signal.aborted) return "interrupted"
    if (yielded) {
      emit({ ...identityOf(start), type: "yielded" })
      return "yielded"
    }
    emit({ ...identityOf(start), type: "settled" })
    return "settled"
  } catch (error) {
    if (abort.signal.aborted) return "interrupted"
    if (yielded) {
      emit({ ...identityOf(start), type: "yielded" })
      return "yielded"
    }
    const failure = input.classifyError?.(error) ?? {
      classification: "worker-failure",
      detail: error instanceof Error ? error.message : "unknown worker failure",
    }
    emit({ ...identityOf(start), type: "failed", ...failure })
    return "failed"
  } finally {
    stopPropagating()
    clearInterval(heartbeat)
    if (beatProbe) clearInterval(beatProbe)
    if (lagProbe) clearInterval(lagProbe)
    client.close(new Error("session worker drain ended"))
    await iterator.return?.(undefined)
  }
}
