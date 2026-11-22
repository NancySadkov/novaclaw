export * as NudgeService from "./nudge-service"

import { and, desc, eq, ne } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { Log } from "@novaclaw/schema/log"
import { AgentConfigStore } from "./agent-config-store"
import { AgentV2 } from "./agent"
import { AgentUsage } from "./agent/usage"
import { Database } from "./database/database"
import { makeGlobalNode } from "./effect/app-node"
import { HostExec } from "./host-exec"
import { JhProcessRunner } from "./jh/process-runner"
import { ConfigNudge } from "./config/nudge"
import { Nudge } from "./nudge"
import { SessionOrigin } from "./session/origin"
import { SessionSchema } from "./session/schema"
import { SessionCompactionTable } from "./session/sql"
import { NudgeDeliveryTable } from "./nudge-delivery.sql"
import { AgentStuck } from "./agent-stuck"
import { SessionCompactionRequest } from "./session/compaction-request"
import { SessionInput } from "./session/input"
import { resolveSessionMode } from "./session/mode"
import { StopMark } from "./session/stop-mark"
import { SessionMessage } from "./session/message"
import { Shell } from "./shell"

export interface Interface {
  readonly beforeTool: (input: {
    readonly sessionID: string
    readonly agentID: string
    readonly callID: string
    readonly name: string
    readonly arguments: unknown
    readonly directory?: string
  }) => Effect.Effect<string | undefined>
  readonly confirmBefore: (input: {
    readonly sessionID: string
    readonly agentID: string
    readonly id: string
    readonly callID: string
  }) => Effect.Effect<boolean>
  readonly deliverScheduled: (input: {
    readonly sessionID: string
    readonly sessionEpoch: number
    readonly scheduleID: string
    readonly occurrence: string
    readonly text: string
    readonly admittedAt: number
    readonly wake: boolean
    readonly admit: (
      messageID: SessionMessage.ID,
      text: string,
      resume: boolean,
    ) => Effect.Effect<string, unknown>
  }) => Effect.Effect<void, unknown>
  readonly claim: (input: {
    readonly sessionID: string
    readonly agentID?: string
    readonly directory: string
    readonly event: Nudge.Event
    readonly roster?: ReadonlyArray<AgentV2.Info>
    readonly judge?: (input: { readonly hook: Nudge.ModelHook }) => Effect.Effect<string, unknown>
    readonly body?: string
  }) => Effect.Effect<ReadonlyArray<ConfigNudge.Info>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/NudgeService") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const agents = yield* AgentConfigStore.Service
    const stuck = yield* AgentStuck.Service
    const compactionRequests = yield* SessionCompactionRequest.Service
    const runner = JhProcessRunner.plannedRunner({
      maxOutputBytes: 16_384,
      plan: ({ command, cwd }) =>
        HostExec.spawnPlan({
          shape: {
            kind: "shell-command",
            shell:
              process.platform === "win32"
                ? (Shell.w64devkitShell() ?? HostExec.resolveShell())
                : HostExec.resolveShell(),
            command,
          },
          cwd,
          worktree: cwd,
          consent: "none",
        }),
    })
    const runScript = (command: string, directory: string) => runner.run({ command, cwd: directory, timeoutMs: 5_000 })
    const recordStuck = Effect.fn("NudgeService.recordStuck")(function* (input: {
      readonly sessionID: string
      readonly agentID: string
    }) {
      const agent = AgentConfigStore.fold((yield* agents.configured())[input.agentID] ?? [])
      const threshold = agent?.stuckCompactionThreshold ?? AgentStuck.DEFAULT_THRESHOLD
      const outcome = yield* stuck.record(input.agentID, { threshold, now: Date.now() })
      if (!outcome.escalated) return
      yield* compactionRequests.request(input.sessionID as SessionSchema.ID, "break")
      yield* Log.event("session.stuck.escalated", {
        "session.id": input.sessionID,
        "stuck.count": outcome.count,
        "stuck.threshold": threshold,
      })
    })
    const renderInline = Effect.fn("NudgeService.renderInline")(function* (
      source: string,
      directory: string,
      absoluteFilePath?: string,
    ) {
      let text = source.trim()
      let count = 0
      for (const match of source.matchAll(/\$\(([^()\r\n]+)\)/g)) {
        count++
        if (count > 4 || match[1]!.length > 512) {
          text = text.replace(match[0], "[inline command omitted: limit reached]")
          continue
        }
        if (match[1]!.trim() === "absolute_file_path") {
          const filePath = absoluteFilePath?.replace(/[\r\n\t]/g, " ") ?? "[path available after a file edit]"
          text = text.replace(match[0], filePath)
          continue
        }
        const result = yield* runScript(match[1]!, directory)
        if (result.exitCode !== 0 || result.timedOut) {
          text = text.replace(match[0], "[command failed]")
          continue
        }
        const output = result.output.trim().slice(0, 1_024)
        const trustedDate =
          /^date(?:\s|$)/.test(match[1]!.trim()) && /^\d{4}-\d{2}-\d{2} [A-Za-z]+( \d{2}:\d{2}(:\d{2})?)?$/.test(output)
        text = text.replace(
          match[0],
          trustedDate
            ? output
            : `${SessionOrigin.externalContentFrame("configured nudge inline command output")}${output}`,
        )
      }
      return text
    })
    const pending = new Map<string, { callID: string; signature: string; confirmed: boolean; at: number }>()
    const pendingKey = (sessionID: string, agentID: string, id: string) => `${sessionID}\u0000${agentID}\u0000${id}`
    const priorDelivery = (sessionID: string, deliveryID: string) =>
      db
        .select({ occurrence: NudgeDeliveryTable.occurrence, firedAt: NudgeDeliveryTable.fired_at })
        .from(NudgeDeliveryTable)
        .where(and(eq(NudgeDeliveryTable.session_id, sessionID), eq(NudgeDeliveryTable.nudge_id, deliveryID)))
        .get()
        .pipe(Effect.orDie)
    const conditionsPass = Effect.fn("NudgeService.conditionsPass")(function* (input: {
      readonly nudge: ConfigNudge.Info
      readonly agentID: string
      readonly directory: string
      readonly now: number
      readonly roster: ReadonlyArray<AgentV2.Info>
    }) {
      const nudge = input.nudge
      if (nudge.minSubordinates !== undefined || nudge.requireNoSubordinates === true) {
        const count = AgentV2.directReports(input.agentID, input.roster).length
        if (nudge.minSubordinates !== undefined && count < nudge.minSubordinates) return false
        if (nudge.requireNoSubordinates === true && count > 0) return false
      }
      if (nudge.tokenRate !== undefined) {
        const { tokens, windowSeconds } = nudge.tokenRate
        const since = AgentUsage.minuteOf(input.now - windowSeconds * 1_000)
        const minutes = yield* AgentUsage.since(db, { agent: input.agentID, minute: since })
        const generated = minutes.reduce((sum, minute) => sum + minute.generated, 0)
        if (generated < tokens) return false
      }
      if (nudge.requireTmpFolder === true) {
        const exists = yield* Effect.promise(() =>
          fs.stat(path.join(input.directory, "tmp")).then(
            (stat) => stat.isDirectory(),
            () => false,
          ),
        )
        if (!exists) return false
      }
      return true
    })
    return Service.of({
      beforeTool: Effect.fn("NudgeService.beforeTool")(function* (input) {
        if ((yield* resolveSessionMode(db, SessionSchema.ID.make(input.sessionID))) !== "agent") return undefined
        const agent = AgentConfigStore.fold((yield* agents.configured())[input.agentID] ?? [])
        if (input.agentID === AgentV2.OWNER_ID || AgentV2.kindOf(agent) !== "agent") return undefined
        const event: Nudge.Event = {
          type: "tool",
          phase: "before",
          id: input.callID,
          name: input.name,
          input: input.arguments,
        }
        const directory = input.directory ?? process.cwd()
        const matched: Array<{ nudge: ConfigNudge.Info; markdownCount?: number }> = []
        for (const nudge of agent?.nudges ?? []) {
          const hook = nudge.hook
          if (hook.type === "markdown-budget") {
            const gate = yield* Effect.promise(() => Nudge.markdownBudgetGate({ hook, event, directory }))
            if (gate !== undefined) matched.push({ nudge, markdownCount: gate.count })
            continue
          }
          if (
            (hook.type === "tool-call" || hook.type === "shell-command") &&
            hook.phase === "before" &&
            Nudge.matches(nudge, event)
          )
            matched.push({ nudge })
        }
        const signature = JSON.stringify([input.name, input.arguments])
        const now = Date.now()
        const waiting = matched.find(({ nudge }) => {
          const key = pendingKey(input.sessionID, input.agentID, nudge.id)
          const prior = pending.get(key)
          return !(prior?.confirmed && prior.signature === signature && now - prior.at < 10 * 60_000)
        })
        if (waiting) {
          const key = pendingKey(input.sessionID, input.agentID, waiting.nudge.id)
          pending.set(key, { callID: input.callID, signature, confirmed: false, at: now })
          const source =
            waiting.markdownCount === undefined
              ? waiting.nudge.text
              : Nudge.markdownCountText(waiting.nudge.text, waiting.markdownCount)
          const rendered = yield* renderInline(source, directory)
          return `${Nudge.prompt({ ...waiting.nudge, text: rendered })}\nThis call was blocked before execution. Find nudge with tool_search if needed, then call nudge({"op":"confirm","id":${JSON.stringify(waiting.nudge.id)},"callId":${JSON.stringify(input.callID)}}) and retry the same call.`
        }
        for (const { nudge } of matched) pending.delete(pendingKey(input.sessionID, input.agentID, nudge.id))
        return undefined
      }),
      confirmBefore: Effect.fn("NudgeService.confirmBefore")(function* (input) {
        const key = pendingKey(input.sessionID, input.agentID, input.id)
        const item = pending.get(key)
        if (!item || item.callID !== input.callID || Date.now() - item.at >= 10 * 60_000) return false
        pending.set(key, { ...item, confirmed: true })
        return true
      }),
      deliverScheduled: Effect.fn("NudgeService.deliverScheduled")(function* (input) {
        if ((yield* resolveSessionMode(db, SessionSchema.ID.make(input.sessionID))) !== "agent") return
        const messageID = SessionMessage.ID.make(
          "msg_" +
            createHash("sha256")
              .update(`${input.sessionID}:${input.sessionEpoch}:${input.scheduleID}:${input.occurrence}`)
              .digest("hex")
              .slice(0, 32),
        )
        const admittedSessionID = yield* input.admit(
          messageID,
          SessionInput.applySteerProvenance(input.text),
          input.wake,
        )
        yield* db
          .insert(NudgeDeliveryTable)
          .values({
            session_id: admittedSessionID,
            nudge_id: `schedule:${input.scheduleID}`,
            occurrence: input.occurrence,
            fired_at: input.admittedAt,
          })
          .onConflictDoUpdate({
            target: [NudgeDeliveryTable.session_id, NudgeDeliveryTable.nudge_id],
            set: { occurrence: input.occurrence, fired_at: input.admittedAt },
            setWhere: ne(NudgeDeliveryTable.occurrence, input.occurrence),
          })
          .run()
          .pipe(Effect.orDie)
      }),
      claim: Effect.fn("NudgeService.claim")(function* (input) {
        if ((yield* resolveSessionMode(db, SessionSchema.ID.make(input.sessionID))) !== "agent") return []
        const agent =
          input.agentID === undefined
            ? undefined
            : AgentConfigStore.fold((yield* agents.configured())[input.agentID] ?? [])
        if (input.agentID === AgentV2.OWNER_ID || AgentV2.kindOf(agent) !== "agent") return []
        if (AgentV2.operationModeOf(agent) === "interactive" && Nudge.ambient(input.event)) return []
        if (input.agentID !== undefined && (yield* AgentConfigStore.paused(agents)).has(input.agentID)) return []
        if (yield* StopMark.stoppedByPerson(db, SessionSchema.ID.make(input.sessionID))) return []
        const compacted = yield* db
          .select({ at: SessionCompactionTable.time_created })
          .from(SessionCompactionTable)
          .where(eq(SessionCompactionTable.session_id, input.sessionID as SessionSchema.ID))
          .orderBy(desc(SessionCompactionTable.seq))
          .limit(1)
          .get()
          .pipe(Effect.orDie)
        let suppressed = 0
        const definitions: Nudge.ScopedDefinition[] = [
          ...(input.agentID === undefined
            ? []
            : (agent?.nudges ?? []).map((nudge) => ({
                nudge,
                deliveryID: `agent:${input.agentID}:${nudge.id}`,
              }))),
        ]
        const claimed: ConfigNudge.Info[] = []
        let stuckDetected = false
        for (const scoped of definitions) {
          if (!Nudge.matches(scoped.nudge, input.event)) continue
          const now = Date.now()
          if (
            !(yield* conditionsPass({
              nudge: scoped.nudge,
              agentID: input.agentID!,
              directory: input.directory,
              now,
              roster: input.roster ?? [],
            }))
          ) {
            suppressed++
            continue
          }
          if (scoped.nudge.stuckDetected === true) stuckDetected = true
          let occurrence = Nudge.occurrenceFor(scoped.nudge, input.event)
          const prior = yield* priorDelivery(input.sessionID, scoped.deliveryID)
          if (
            prior &&
            !Nudge.periodic(occurrence) &&
            scoped.nudge.spammable !== true &&
            Date.now() - prior.firedAt < Nudge.QUIET_INTERVAL_MS
          ) {
            suppressed++
            continue
          }
          if (scoped.nudge.cooldownSeconds !== undefined && prior) {
            const cooldownMs = scoped.nudge.cooldownSeconds * 1_000
            if (now - prior.firedAt < cooldownMs) {
              suppressed++
              continue
            }
          }
          let hookOutput = ""
          if (scoped.nudge.hook.type === "script") {
            const result = yield* runScript(scoped.nudge.hook.command, input.directory)
            if (result.exitCode !== 0 || result.timedOut) continue
            hookOutput = result.output.trim()
            occurrence = `script:${createHash("sha256").update(hookOutput).digest("hex")}`
          }
          if (
            prior &&
            !Nudge.deliverable({
              prior,
              occurrence,
              spammable: scoped.nudge.spammable === true,
              now,
              compactedAfter: compacted !== undefined && compacted.at > prior.firedAt,
            })
          ) {
            suppressed++
            continue
          }
          let generatedBody: string | undefined
          const modelHook = scoped.nudge.hook
          if (Nudge.isModelHook(modelHook)) {
            if (!input.judge) continue
            const reply = yield* input.judge({ hook: modelHook }).pipe(Effect.catchCause(() => Effect.succeed("")))
            if (modelHook.type === "ask") {
              if (!Nudge.answeredYes(reply)) continue
            } else {
              generatedBody = Nudge.fencedBody(reply)
              if (generatedBody === undefined) continue
            }
          }
          if (scoped.nudge.hook.type === "new-day") {
            const seeded = yield* db
              .insert(NudgeDeliveryTable)
              .values({
                session_id: input.sessionID,
                nudge_id: scoped.deliveryID,
                occurrence,
                fired_at: 0,
              })
              .onConflictDoNothing()
              .returning({ occurrence: NudgeDeliveryTable.occurrence })
              .get()
              .pipe(Effect.orDie)
            if (seeded) continue
          }
          const rendered = scoped.nudge.script?.trim()
            ? yield* runScript(scoped.nudge.script, input.directory)
            : undefined
          const dynamic = rendered?.exitCode === 0 && !rendered.timedOut ? rendered.output.trim() : ""
          const absoluteFilePath =
            input.event.type !== "file-edit"
              ? undefined
              : path.isAbsolute(input.event.path)
                ? input.event.path
                : path.resolve(input.directory, input.event.path)
          const interpolated =
            input.body ?? generatedBody ?? (yield* renderInline(scoped.nudge.text, input.directory, absoluteFilePath))
          const text = [
            input.event.type === "working-folder" ? Nudge.workingFolderText(interpolated, input.event.listing) : interpolated,
            hookOutput ? SessionOrigin.externalContentFrame("configured nudge hook output") + hookOutput : "",
            dynamic ? SessionOrigin.externalContentFrame("configured nudge script output") + dynamic : "",
          ]
            .filter(Boolean)
            .join("\n")
          if (!text) continue
          const recorded = yield* db
            .insert(NudgeDeliveryTable)
            .values({
              session_id: input.sessionID,
              nudge_id: scoped.deliveryID,
              occurrence,
              fired_at: now,
            })
            .onConflictDoUpdate({
              target: [NudgeDeliveryTable.session_id, NudgeDeliveryTable.nudge_id],
              set: { occurrence, fired_at: now },
              setWhere: ne(NudgeDeliveryTable.occurrence, occurrence),
            })
            .returning({ occurrence: NudgeDeliveryTable.occurrence })
            .get()
            .pipe(Effect.orDie)
          if (!recorded) continue
          claimed.push({ ...scoped.nudge, text })
        }
        if (stuckDetected && input.agentID !== undefined)
          yield* recordStuck({ sessionID: input.sessionID, agentID: input.agentID })
        if (suppressed > 0)
          yield* Log.event("session.nudge.quiet", {
            "session.id": input.sessionID,
            "nudge.suppressed": suppressed,
          })
        return claimed
      }),
    })
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(Database.defaultLayer),
  Layer.provide(AgentConfigStore.defaultLayer),
  Layer.provide(AgentStuck.defaultLayer),
  Layer.provide(SessionCompactionRequest.defaultLayer),
)
export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [Database.node, AgentConfigStore.node, AgentStuck.node, SessionCompactionRequest.node],
})
