export * as ColleagueHandoff from "./colleague-handoff"

import { and, desc, eq, gte, or, sql } from "drizzle-orm"
import { Clock, Context, Effect, Layer, Schema, Semaphore } from "effect"
import { AgentConfigStore } from "../agent-config-store"
import { AgentConfigTable } from "../agent-config/sql"
import { ConfigStoreWrite } from "../config-store-write"
import { AgentRetire } from "../agent/retire"
import { OfficerCap } from "../agent/officer-cap"
import { ColleagueBound } from "./colleague-bound"
import { ColleagueMessageRate } from "./colleague-message-rate"
import { ConfigAgent } from "../config/agent"
import { Config } from "../config"
import { Log } from "@novaclaw/schema/log"
import { StopMark } from "./stop-mark"
import { OfficerName } from "../agent/officer-name"
import { Database } from "../database/database"
import { Identifier } from "../id/id"
import { EventV2 } from "../event"
import { makeLocationNode } from "../effect/app-node"
import { ColleagueNote } from "./colleague-note"
import * as ColleagueRoute from "./colleague-route"
import { SessionInputTable, SessionMessageTable, SessionTable } from "./sql"
import { SessionInput } from "./input"
import { resolveSessionMode } from "./mode"
import { SessionMessage } from "./message"
import { SessionRunCoordinator } from "./run-coordinator"
import { SessionSchema } from "./schema"
import { AgentV2 } from "../agent"
import { SessionStore } from "./store"
import { ColleagueStall } from "./colleague-stall"
import { isSteerText } from "./steer-provenance"
import { ProjectV2 } from "../project"
import { ensureLiveChat } from "../session"


interface PeerContext {
  readonly label: string | undefined
  readonly participants: ReadonlyArray<string>
  readonly path: ReadonlyArray<string>
  readonly hops: number
  readonly conversation: string | undefined
}

const lastPeerContext = (db: Database.Interface["db"], session: SessionSchema.ID): Effect.Effect<PeerContext> =>
  db
    .select({ id: SessionMessageTable.id, type: SessionMessageTable.type, data: SessionMessageTable.data })
    .from(SessionMessageTable)
    .where(
      and(
        eq(SessionMessageTable.session_id, session),
        or(eq(SessionMessageTable.type, "user"), eq(SessionMessageTable.type, "colleague")),
      ),
    )
    .orderBy(desc(SessionMessageTable.seq))
    .limit(PEER_LOOKBACK)
    .all()
    .pipe(
      Effect.map((rows) => {
        let label: string | undefined
        let hops: number | undefined
        let path: ReadonlyArray<string> | undefined
        let participants: ReadonlyArray<string> | undefined
        let conversation: string | undefined
        for (const row of rows) {
          if (row.type === "colleague") {
            const peer = row.data as {
              readonly sender?: string
              readonly hops?: number
              readonly path?: ReadonlyArray<string>
              readonly participants?: ReadonlyArray<string>
              readonly conversation?: string
            }
            if (label === undefined && typeof peer.sender === "string") label = peer.sender
            if (hops === undefined) hops = typeof peer.hops === "number" ? peer.hops : 0
            if (path === undefined) path = Array.isArray(peer.path) ? peer.path : []
            if (participants === undefined) participants = Array.isArray(peer.participants) ? peer.participants : []
            if (conversation === undefined && typeof peer.conversation === "string") conversation = peer.conversation
            if (label !== undefined && hops !== undefined) break
            continue
          }
          if (ColleagueStall.isNotice(String(row.id))) continue
          if (isSteerText(String((row.data as { text?: string } | undefined)?.text ?? ""))) continue
          const origin = (
            row.data as {
              readonly origin?: {
                readonly via?: string
                readonly label?: string
                readonly hops?: number
                readonly path?: ReadonlyArray<string>
                readonly participants?: ReadonlyArray<string>
                readonly conversation?: string
              }
            }
          )?.origin
          const peer = origin?.via === "agent"
          if (peer && label === undefined && typeof origin?.label === "string") label = origin.label
          if (hops === undefined) hops = peer ? (typeof origin?.hops === "number" ? origin.hops : 0) : 0
          if (path === undefined) path = peer && Array.isArray(origin?.path) ? origin.path : []
          if (participants === undefined)
            participants = peer && Array.isArray(origin?.participants) ? origin.participants : []
          if (conversation === undefined && peer && typeof origin?.conversation === "string")
            conversation = origin.conversation
          if (label !== undefined && hops !== undefined) break
        }
        return {
          label,
          hops: hops ?? 0,
          path: path ?? [],
          participants: participants ?? [],
          conversation,
        } satisfies PeerContext
      }),
      Effect.orDie,
    )

const PEER_LOOKBACK = 12

export interface Delivery {
  readonly human?: boolean
  readonly delivered: boolean
  readonly started: boolean
  readonly recipient?: string | undefined
  readonly redirected?: boolean | undefined
  readonly deferred?: string | undefined
  readonly paused?: ReadonlyArray<string> | undefined
  readonly refused?: string | undefined
}

export interface GroupDelivery {
  readonly conversation?: string | undefined
  readonly delivered: ReadonlyArray<string>
  readonly missing: ReadonlyArray<string>
  readonly started: boolean
  readonly redirected?: ReadonlyArray<{ readonly requested: string; readonly recipient: string }> | undefined
  readonly deferred?: string | undefined
  readonly paused?: ReadonlyArray<string> | undefined
  readonly refused?: string | undefined
}

export interface Hired {
  readonly id: string
  readonly name: string
}

export interface HireRefused {
  readonly refused: string
}

export type HireOutcome = Hired | HireRefused

export interface Interface {
  readonly hire: (input: {
    readonly title: string
    readonly brief: string
    readonly bySession?: SessionSchema.ID | undefined
  }) => Effect.Effect<HireOutcome>
  readonly setSuperior: (input: {
    readonly colleague: string
    readonly superior: string
    readonly bySession?: SessionSchema.ID | undefined
  }) => Effect.Effect<boolean>
  readonly retire: (colleague: string) => Effect.Effect<boolean>
  readonly deliver: (input: {
    readonly from: SessionSchema.ID
    readonly colleague: string
    readonly message: string
  }) => Effect.Effect<Delivery>
  readonly deliverGroup: (input: {
    readonly from: SessionSchema.ID
    readonly colleagues: ReadonlyArray<string>
    readonly message: string
  }) => Effect.Effect<GroupDelivery>
  readonly promptAsOperator: (input: {
    readonly from: SessionSchema.ID
    readonly colleague: string
    readonly message: string
  }) => Effect.Effect<OperatorPrompt>
}

export type OperatorPrompt =
  | { readonly refused: string }
  | { readonly recipient: string; readonly chatID: SessionSchema.ID; readonly started: boolean }

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/ColleagueHandoff") {}

const deferredWakes = new Map<string, NodeJS.Timeout>()
export const scheduleDeferredWake = (
  chatID: SessionSchema.ID,
  wake: (id: SessionSchema.ID) => Effect.Effect<boolean>,
  delayMs = 60_000,
  pending?: () => Effect.Effect<boolean>,
): void => {
  if (deferredWakes.has(chatID)) return
  const timer = setTimeout(() => {
    deferredWakes.delete(chatID)
    void Effect.runPromise(
      pending
        ? pending().pipe(Effect.flatMap((queued) => (queued ? wake(chatID) : Effect.succeed(true))))
        : wake(chatID),
    ).then(
      (started) => {
        if (!started) scheduleDeferredWake(chatID, wake, delayMs, pending)
      },
      (error) => {
        process.stderr.write(`Deferred colleague wake failed for ${chatID}: ${String(error)}\n`)
        scheduleDeferredWake(chatID, wake, delayMs, pending)
      },
    )
  }, delayMs)
  timer.unref()
  deferredWakes.set(chatID, timer)
}

const landColleagueMessage = (
  deps: {
    readonly db: Database.Interface["db"]
    readonly events: EventV2.Interface
    readonly wake: (id: SessionSchema.ID) => Effect.Effect<boolean>
  },
  args: {
    readonly chatID: SessionSchema.ID
    readonly from: SessionSchema.ID
    readonly message: string
    readonly label: string | undefined
    readonly fromWorker?: boolean | undefined
    readonly routedFrom?: string | undefined
    readonly turn: ReturnType<typeof ColleagueNote.turnFor>
    readonly hop: number
    readonly path?: ReadonlyArray<string> | undefined
    readonly conversation?: string | undefined
    readonly participants?: ReadonlyArray<string> | undefined
    readonly recipient?: string | undefined
    readonly wake?: boolean | undefined
    readonly deferWake?: boolean | undefined
    readonly roster: ReadonlyArray<AgentV2.Info>
  },
) =>
  Effect.gen(function* () {
    const human = (yield* resolveSessionMode(deps.db, args.chatID)) === "human"
    const sender = args.label ?? String(args.from)
    const nameOf = (id: string) => AgentV2.nameOf(id, args.roster)
    const names = Object.fromEntries([sender, ...(args.participants ?? [])].map((id) => [id, nameOf(id)]))
    yield* SessionInput.admit(deps.db, deps.events, {
      id: SessionMessage.ID.create(),
      sessionID: args.chatID,
      prompt: {
        text: human
          ? `${args.message}${args.routedFrom === undefined ? "" : ColleagueNote.rerouteNote(args.routedFrom)}`
          : ColleagueNote.compose({
              message: args.message,
              from: nameOf(sender),
              turn: args.turn,
              fromWorker: args.fromWorker,
              ...(args.routedFrom === undefined ? {} : { routedFrom: args.routedFrom }),
              ...(args.participants === undefined
                ? {}
                : {
                    group: args.participants.filter((id) => id !== args.recipient && id !== sender).map(nameOf),
                  }),
            }),
        files: [],
        agents: [],
        origin: {
          via: "agent",
          sessionID: args.from,
          relation: "peer",
          turn: args.turn,
          hops: args.hop,
          ...(args.turn === "announce" ? { announce: true as const } : {}),
          ...(args.path === undefined || args.path.length === 0 ? {} : { path: [...args.path] }),
          ...(args.label === undefined ? {} : { label: args.label }),
          ...(args.conversation === undefined ? {} : { conversation: args.conversation }),
          ...(args.participants === undefined ? {} : { participants: [...args.participants] }),
          names,
        },
      },
      delivery: "queue",
    }).pipe(Effect.orDie)
    if (human) return false
    if (yield* StopMark.stoppedByPerson(deps.db, args.chatID)) {
      yield* Log.event("session.colleague.wake.held", {
        "session.id": args.chatID,
        "session.reason": "stopped",
      })
      return false
    }
    if (args.wake === false) {
      if (args.deferWake)
        scheduleDeferredWake(args.chatID, deps.wake, 60_000, () =>
          SessionInput.hasPending(deps.db, args.chatID, "queue"),
        )
      return false
    }
    const started = yield* deps.wake(args.chatID).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          process.stderr.write(`Colleague message stored but wake failed for ${args.chatID}: ${String(cause)}\n`)
          return false
        }),
      ),
    )
    if (!started)
      scheduleDeferredWake(args.chatID, deps.wake, 60_000, () => SessionInput.hasPending(deps.db, args.chatID, "queue"))
    return started
  })

const openChat = (
  input: { readonly chat: (colleague: string) => Effect.Effect<SessionSchema.ID | undefined> },
  colleague: string,
): Effect.Effect<SessionSchema.ID | undefined> => input.chat(colleague)

const messageRateLane = Effect.runSync(Semaphore.make(1))

const messageRateRefusal = (input: {
  readonly db: Database.Interface["db"]
  readonly sender: string | undefined
  readonly recipients: ReadonlyArray<string>
  readonly roster: ReadonlyArray<AgentV2.Info>
  readonly now: number
}): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    if (
      !input.sender ||
      !input.roster.some((agent) => String(agent.id) === input.sender && AgentV2.kindOf(agent) === "agent")
    )
      return undefined
    const configuredRows = yield* input.db
      .select({ name: AgentConfigTable.name, layers: AgentConfigTable.layers })
      .from(AgentConfigTable)
      .all()
      .pipe(Effect.orDie)
    const configured = Object.fromEntries(configuredRows.map((row) => [row.name, row.layers]))
    const intervals = Object.fromEntries(
      input.roster.map((agent) => {
        const id = String(agent.id)
        return [
          id,
          AgentConfigStore.fold(configured[id] ?? [])?.colleagueMessageIntervalMinutes ??
            ColleagueMessageRate.DEFAULT_MINUTES,
        ]
      }),
    )
    const longest = Math.max(...Object.values(intervals))
    const rows = yield* input.db
      .select({
        sender: sql<string | null>`json_extract(${SessionInputTable.prompt}, '$.origin.label')`,
        recipient: SessionTable.agent,
        at: SessionInputTable.time_created,
      })
      .from(SessionInputTable)
      .innerJoin(SessionTable, eq(SessionTable.id, SessionInputTable.session_id))
      .where(
        and(
          gte(SessionInputTable.time_created, input.now - longest * 60_000),
          sql`json_extract(${SessionInputTable.prompt}, '$.origin.via') = 'agent'`,
          sql`json_extract(${SessionInputTable.prompt}, '$.origin.relation') = 'peer'`,
        ),
      )
      .all()
      .pipe(Effect.orDie)
    return ColleagueMessageRate.refusal({
      sender: input.sender,
      recipients: input.recipients,
      roster: input.roster,
      intervals,
      messages: rows.flatMap((row) =>
        row.sender && row.recipient ? [{ sender: row.sender, recipient: row.recipient, at: row.at }] : [],
      ),
      now: input.now,
    })
  })

export const fromParts = (input: {
  readonly db: Database.Interface["db"]
  readonly events: EventV2.Interface
  readonly session: (id: SessionSchema.ID) => Effect.Effect<ColleagueRoute.Sender | undefined>
  readonly wake: (id: SessionSchema.ID) => Effect.Effect<boolean>
  readonly store: AgentConfigStore.Interface
  readonly chat: (colleague: string) => Effect.Effect<SessionSchema.ID | undefined>
  readonly refresh: Effect.Effect<void>
  readonly takenNames: Effect.Effect<ReadonlyArray<string>>
  readonly forget: (colleague: string) => Effect.Effect<void>
  readonly paused?: (colleague: string) => Effect.Effect<boolean>
  readonly roster: Effect.Effect<ReadonlyArray<AgentV2.Info>>
  readonly maxOfficers?: Effect.Effect<number>
}): Interface => ({
  promptAsOperator: Effect.fn("ColleagueHandoff.promptAsOperator")(function* (request) {
    const sender = yield* input.session(request.from)
    const operator = yield* input.store.operatorAgent()
    if (sender?.agent === undefined || sender.parentID !== undefined || String(sender.agent) !== operator)
      return {
        refused:
          "Only the instance operator may prompt a colleague directly, and only from their own chat. Use the colleague tool to ask instead.",
      }
    const roster = yield* input.roster
    const recipient = AgentV2.idOf(roster, request.colleague)
    if (recipient === String(sender.agent)) return { refused: "That is your own chat; write there yourself." }
    if (!roster.some((agent) => String(agent.id) === recipient))
      return { refused: `No colleague is called ${request.colleague}.` }
    if (AgentV2.kindOf(roster.find((agent) => String(agent.id) === recipient)!) === "chat")
      return { refused: `${AgentV2.nameOf(recipient, roster)} is a plain chat and takes prompts only from its person.` }
    const chatID = yield* input.chat(recipient)
    if (chatID === undefined) return { refused: `${AgentV2.nameOf(recipient, roster)} has no chat to write into.` }
    yield* SessionInput.admit(input.db, input.events, {
      id: SessionMessage.ID.create(),
      sessionID: chatID,
      prompt: {
        text: request.message,
        files: [],
        agents: [],
        origin: {
          via: "operator",
          sessionID: request.from,
          agent: String(sender.agent),
          name: AgentV2.nameOf(String(sender.agent), roster),
        },
      },
      delivery: "queue",
    }).pipe(Effect.orDie)
    if ((yield* resolveSessionMode(input.db, chatID)) === "human") return { recipient, chatID, started: false }
    const started = yield* input.wake(chatID).pipe(Effect.catchCause(() => Effect.succeed(false)))
    if (!started)
      scheduleDeferredWake(chatID, input.wake, 60_000, () => SessionInput.hasPending(input.db, chatID, "queue"))
    return { recipient, chatID, started }
  }),
  hire: Effect.fn("ColleagueHandoff.hire")(function* (request) {
    const staffing = request.bySession === undefined ? undefined : (yield* input.session(request.bySession))?.agent
    if (!AgentV2.mayStaff(staffing))
      return yield* Effect.die(
        new Error(`${staffing ?? "an unnamed session"} may not staff the roster — hiring is Nova's alone`),
      )
    const roster = yield* input.roster
    const max = yield* input.maxOfficers ?? Effect.succeed(OfficerCap.DEFAULT_MAX_OFFICERS)
    if (OfficerCap.atCapacity({ roster, max }))
      return { refused: OfficerCap.refusal({ count: OfficerCap.count(roster), max }) }
    const drawn = OfficerName.pick({ taken: yield* input.takenNames, random: Math.random })
    const display = OfficerName.display(drawn)
    const id = AgentV2.mintID()
    yield* input.store.setLayers(id, [
      Schema.decodeUnknownSync(ConfigAgent.Info)({
        name: display,
        title: request.title,
        system: request.brief,
        mode: "primary",
      }),
    ])
    yield* input.refresh
    return { id, name: display }
  }),
  setSuperior: Effect.fn("ColleagueHandoff.setSuperior")(function* (request) {
    const staffing = request.bySession === undefined ? undefined : (yield* input.session(request.bySession))?.agent
    if (!AgentV2.mayStaff(staffing)) return false
    if (AgentV2.isProtected(request.colleague) || request.colleague === request.superior || input.roster === undefined)
      return false
    const roster = yield* input.roster
    const target = roster.find((agent) => String(agent.id) === request.colleague)
    const resolved = AgentV2.resolveSuperior(request.colleague, request.superior, roster)
    if (target === undefined || resolved === undefined || String(resolved.id) !== request.superior) return false
    if (AgentV2.reportsToOwner(request.colleague, roster) || request.superior === String(AgentV2.OWNER_ID)) return false
    const layers = (yield* input.store.agents())[request.colleague] ?? []
    const current = AgentConfigStore.fold(layers)
    if (current === undefined) return false
    yield* input.store.setLayers(request.colleague, [
      Schema.decodeUnknownSync(ConfigAgent.Info)({ ...current, superior: request.superior }),
    ])
    yield* input.refresh
    return true
  }),
  retire: Effect.fn("ColleagueHandoff.retire")(function* (colleague) {
    if (AgentV2.isProtected(colleague)) return false
    if (AgentV2.reportsToOwner(colleague, yield* input.roster)) return false
    const configured = yield* input.store.agents()
    for (const [id, layers] of Object.entries(configured)) {
      const current = AgentConfigStore.fold(layers)
      if (current?.superior !== colleague) continue
      const { superior: _retired, ...rest } = current
      yield* input.store.setLayers(id, [Schema.decodeUnknownSync(ConfigAgent.Info)(rest)])
    }
    yield* input.forget(colleague)
    yield* AgentConfigStore.retire(input.store, colleague)
    yield* input.refresh
    return true
  }),
  deliver: Effect.fn("ColleagueHandoff.deliver")(function* (request) {
    return yield* messageRateLane.withPermits(1)(
      Effect.gen(function* () {
        const sender = yield* input.session(request.from)
        const roster = yield* input.roster
        const route = ColleagueRoute.route(sender, request.colleague, roster)
        if (route.kind === "unavailable")
          return { delivered: false, started: false, refused: `NOT SENT. ${route.reason}` }
        const recipient = route.kind === "officer" ? route.recipient : String(route.sessionID)
        if (route.kind === "officer" && input.paused !== undefined && (yield* input.paused(route.recipient)))
          return {
            delivered: false,
            started: false,
            recipient,
            paused: [recipient],
            refused:
              `NOT SENT. ${AgentV2.nameOf(recipient, roster)} is paused (set aside), so it takes no messages until it is resumed. ` +
              `Tell the operator it is paused, or have that officer's superior or the operator resume it.`,
          }
        const now = yield* Clock.currentTimeMillis
        if (route.kind === "officer") {
          const rate = yield* messageRateRefusal({
            db: input.db,
            sender: sender?.agent,
            recipients: [recipient],
            roster,
            now,
          })
          if (rate) return { delivered: false, started: false, refused: rate }
        }
        const chatID = route.kind === "officer" ? yield* openChat(input, route.recipient) : route.sessionID
        if (chatID === undefined)
          return {
            delivered: false,
            started: false,
            refused: `NOT SENT. ${AgentV2.nameOf(recipient, roster)} has no available chat.`,
          }
        const label = sender?.parentID === undefined ? sender?.agent : String(request.from)
        const context = yield* lastPeerContext(input.db, request.from)
        const askedByRecipient = context.label === recipient
        const turn = ColleagueNote.turnFor({ askedByRecipient })
        const conversation =
          turn === "answer"
            ? (context.conversation ?? Identifier.ascending("conversation"))
            : Identifier.ascending("conversation")
        const hop = ColleagueBound.nextHop(context.hops)
        const path = ColleagueBound.extendPath(context.path, label)
        const cycling = ColleagueBound.closesCycle({
          path,
          target: recipient,
          answering: askedByRecipient,
          room: context.participants,
        })
        const overBudget =
          ColleagueBound.exceedsHopCap(hop) || !ColleagueBound.hasCapacityFor(String(request.from), now, 1)
        const deferred = cycling
          ? "colleague chain would loop"
          : overBudget
            ? "colleague activity budget reached"
            : undefined
        if (deferred === undefined) ColleagueBound.record(String(request.from), now)
        const started = yield* landColleagueMessage(input, {
          chatID,
          from: request.from,
          message: request.message,
          label,
          fromWorker: route.kind === "worker-parent",
          routedFrom:
            route.kind === "officer" && route.redirected ? AgentV2.nameOf(request.colleague.trim(), roster) : undefined,
          turn,
          hop,
          path,
          conversation,
          wake: deferred === undefined,
          deferWake: deferred !== undefined,
          roster,
        })
        return {
          delivered: true,
          started,
          recipient,
          redirected: route.redirected,
          deferred,
          human: (yield* resolveSessionMode(input.db, chatID)) === "human",
        }
      }),
    )
  }),
  deliverGroup: Effect.fn("ColleagueHandoff.deliverGroup")(function* (request) {
    return yield* messageRateLane.withPermits(1)(
      Effect.gen(function* () {
        const sender = yield* input.session(request.from)
        const label = sender?.parentID === undefined ? sender?.agent : String(request.from)
        const named = [...new Set(request.colleagues.map((id) => id.trim()).filter((id) => id !== ""))].filter(
          (id) => id !== label,
        )
        if (named.length === 0)
          return {
            delivered: [],
            missing: [],
            started: false,
            refused: "Name at least one colleague other than yourself — call `list` to see who works here.",
          }

        const reachable: string[] = []
        const missing: string[] = []
        const pausedRecipients = new Set<string>()
        const redirected: Array<{ requested: string; recipient: string }> = []
        const roster = yield* input.roster
        const chats = new Map<string, SessionSchema.ID>()
        const reroutedFrom = new Map<string, string>()
        for (const colleague of named) {
          const route = ColleagueRoute.route(sender, colleague, roster)
          if (route.kind === "unavailable") {
            missing.push(colleague)
            continue
          }
          const recipient = route.kind === "officer" ? route.recipient : String(route.sessionID)
          if (route.kind === "officer" && input.paused !== undefined && (yield* input.paused(route.recipient))) {
            pausedRecipients.add(recipient)
            continue
          }
          const chatID = route.kind === "officer" ? yield* openChat(input, route.recipient) : route.sessionID
          if (chatID === undefined) {
            missing.push(colleague)
            continue
          }
          if (route.redirected) {
            redirected.push({ requested: colleague, recipient })
            reroutedFrom.set(recipient, colleague)
          }
          if (chats.has(recipient)) continue
          reachable.push(recipient)
          chats.set(recipient, chatID)
        }
        if (reachable.length === 0) {
          if (pausedRecipients.size > 0)
            return {
              delivered: [],
              missing,
              started: false,
              paused: [...pausedRecipients],
              refused:
                `NOT SENT. ${[...pausedRecipients].map((id) => AgentV2.nameOf(id, roster)).join(", ")} ${pausedRecipients.size === 1 ? "is" : "are"} paused ` +
                `(set aside), so ${pausedRecipients.size === 1 ? "it takes" : "they take"} no messages until resumed. ` +
                `Tell the operator, or have the operator or a superior resume ${pausedRecipients.size === 1 ? "it" : "them"}.`,
            }
          return {
            delivered: [],
            missing,
            started: false,
            refused:
              `NOT SENT. Nobody in that list works here (${missing.map((id) => AgentV2.nameOf(id, roster)).join(", ")}) — call \`list\` to see who ` +
              `does. Do NOT tell anyone it was delivered.`,
          }
        }

        const now = yield* Clock.currentTimeMillis
        const recipients = reachable
        const rate = yield* messageRateRefusal({
          db: input.db,
          sender: sender?.agent,
          recipients,
          roster,
          now,
        })
        if (rate) return { delivered: [], missing, started: false, refused: rate, paused: [...pausedRecipients] }

        const context = yield* lastPeerContext(input.db, request.from)
        const hop = ColleagueBound.nextHop(context.hops)
        const path = ColleagueBound.extendPath(context.path, label)
        const cycling = recipients.filter((colleague) =>
          ColleagueBound.closesCycle({
            path,
            target: colleague,
            answering: context.label === colleague,
            room: context.participants,
          }),
        )
        const overBudget =
          ColleagueBound.exceedsHopCap(hop) ||
          !ColleagueBound.hasCapacityFor(String(request.from), now, recipients.length)
        const deferred =
          cycling.length > 0
            ? "colleague chain would loop"
            : overBudget
              ? "colleague activity budget reached"
              : undefined
        if (deferred === undefined) ColleagueBound.recordMany(String(request.from), now, recipients.length)

        const conversation = Identifier.ascending("conversation")
        const participants = [label ?? String(request.from), ...recipients]
        const turns = recipients.map((colleague) => ({
          colleague,
          turn: ColleagueNote.turnFor({ askedByRecipient: context.label === colleague }),
        }))
        const replying = ColleagueNote.isReply(turns.map((entry) => entry.turn))
        let started = false
        for (const entry of turns) {
          const chatID = chats.get(entry.colleague)
          if (chatID === undefined) continue
          const announced = replying && entry.turn !== "answer"
          const woke = yield* landColleagueMessage(input, {
            chatID,
            from: request.from,
            message: request.message,
            label,
            fromWorker: sender?.parentID !== undefined,
            routedFrom: (() => {
              const from = reroutedFrom.get(entry.colleague)
              return from === undefined ? undefined : AgentV2.nameOf(from, roster)
            })(),
            turn: announced ? "announce" : entry.turn,
            hop,
            path,
            conversation,
            participants,
            recipient: entry.colleague,
            wake: !announced && deferred === undefined,
            deferWake: deferred !== undefined,
            roster,
          })
          started = started || woke
        }
        return {
          conversation,
          delivered: recipients,
          missing,
          started,
          redirected,
          deferred,
          paused: [...pausedRecipients],
        }
      }),
    )
  }),
})

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const events = yield* EventV2.Service
    const sessions = yield* SessionStore.Service
    const wake = yield* SessionRunCoordinator.Wake
    const store = yield* AgentConfigStore.Service
    const agents = yield* AgentV2.Service
    const projects = yield* ProjectV2.Service
    const config = yield* Config.Service
    return Service.of(
      fromParts({
        db,
        events,
        session: (id) => sessions.get(id),
        wake: (id) => wake.wake(id),
        store,
        chat: (colleague) =>
          ensureLiveChat({ db, events, projects, store: sessions, agentConfigs: store }, AgentV2.ID.make(colleague)),
        refresh: ConfigStoreWrite.refreshDomain("agents"),
        roster: agents.all(),
        maxOfficers: config.entries().pipe(
          Effect.orDie,
          Effect.map((entries) => Config.latest(entries, "max_officers") ?? OfficerCap.DEFAULT_MAX_OFFICERS),
        ),
        forget: (colleague) => AgentRetire.everything({ db, events, agent: colleague, at: Date.now() }),
        paused: (colleague) =>
          agents.all().pipe(Effect.map((all) => all.find((one) => String(one.id) === colleague)?.paused === true)),
        takenNames: agents.all().pipe(Effect.map((all) => all.flatMap((one) => [String(one.id), one.name ?? ""]))),
      }),
    )
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [
    Database.node,
    EventV2.node,
    ProjectV2.node,
    SessionStore.node,
    SessionRunCoordinator.wakeNode,
    AgentConfigStore.node,
    AgentV2.node,
    Config.node,
  ],
})
