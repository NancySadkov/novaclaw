export * as BashJobs from "./bash-jobs"


import { and, desc, eq, inArray, lt } from "drizzle-orm"
import { Cause, Context, Data, Deferred, Duration, Effect, Fiber, Layer, Stream } from "effect"
import type { ChildProcess } from "effect/unstable/process"
import { ascending } from "@novaclaw/schema/identifier"
import { Database } from "../database/database"
import { makeGlobalNode, makeLocationNode } from "../effect/app-node"
import { AppProcess } from "../process"
import { BashJobTable } from "./bash-jobs.sql"

export const MAX_JOBS_PER_SESSION = 5
export const FINISHED_JOB_TTL_MS = 10 * 60 * 1_000
export const ROW_TTL_MS = 7 * 24 * 60 * 60 * 1_000
const FLUSH_INTERVAL_MS = 2_000

export interface Snapshot {
  readonly id: string
  readonly command: string
  readonly running: boolean
  readonly elapsedMs: number
  readonly output: string
  readonly truncated: boolean
  readonly exit?: number
  readonly interrupted?: boolean
  readonly interruptionReason?: string
}

export interface RunningJob {
  readonly id: string
  readonly sessionID: string
  readonly command: string
  readonly startedAt: number
}

export const listRunning = Effect.fn("BashJobs.listRunning")(function* (
  db: Database.Interface["db"],
  sessionIDs: readonly string[],
) {
  if (sessionIDs.length === 0) return [] as RunningJob[]
  const rows = yield* db
    .select({
      id: BashJobTable.id,
      sessionID: BashJobTable.owner,
      command: BashJobTable.command,
      startedAt: BashJobTable.time_started,
    })
    .from(BashJobTable)
    .where(and(eq(BashJobTable.status, "running"), inArray(BashJobTable.owner, sessionIDs)))
    .orderBy(desc(BashJobTable.time_started))
    .all()
    .pipe(Effect.orDie)
  return rows satisfies RunningJob[]
})

export const interruptSessions = Effect.fn("BashJobs.interruptSessions")(function* (
  db: Database.Interface["db"],
  sessionIDs: readonly string[],
) {
  if (sessionIDs.length === 0) return 0
  const now = Date.now()
  const settled = yield* db
    .update(BashJobTable)
    .set({ status: "interrupted", time_done: now })
    .where(and(eq(BashJobTable.status, "running"), inArray(BashJobTable.owner, sessionIDs)))
    .returning({ id: BashJobTable.id })
    .all()
    .pipe(Effect.orDie)
  return settled.length
})

export class JobNotFoundError extends Data.TaggedError("BashJobs.NotFoundError")<{ id: string }> {}
export class JobLimitError extends Data.TaggedError("BashJobs.LimitError")<{ limit: number }> {}
export class JobLaunchError extends Data.TaggedError("BashJobs.LaunchError")<{ reason: string }> {}

export interface KillRelay {
  readonly register: (jobID: string, owner: string, stop: (reason: string) => Effect.Effect<void>) => Effect.Effect<void>
  readonly unregister: (jobID: string) => Effect.Effect<void>
  readonly stopOwner: (owner: string, reason: string) => Effect.Effect<number>
}

export class KillRelayService extends Context.Service<KillRelayService, KillRelay>()(
  "@novaclaw/v2/BashJobsKillRelay",
) {}

const killRelayLayer: Layer.Layer<KillRelayService, never, never> = Layer.effect(
  KillRelayService,
  Effect.sync(() => {
    const live = new Map<string, { owner: string; stop: (reason: string) => Effect.Effect<void> }>()
    return KillRelayService.of({
      register: (jobID, owner, stop) =>
        Effect.sync(() => {
          live.set(jobID, { owner, stop })
        }),
      unregister: (jobID) =>
        Effect.sync(() => {
          live.delete(jobID)
        }),
      stopOwner: (owner, reason) =>
        Effect.gen(function* () {
          const targets = [...live.values()].filter((entry) => entry.owner === owner)
          yield* Effect.forEach(targets, (entry) => entry.stop(reason), { concurrency: "unbounded", discard: true })
          return targets.length
        }),
    })
  }),
)

export const killRelayNode = makeGlobalNode({ service: KillRelayService, layer: killRelayLayer, deps: [] })

export const killRelayServiceLayer: Layer.Layer<KillRelayService, never, never> = killRelayLayer

interface JobState {
  readonly id: string
  readonly owner: string
  readonly callID?: string
  readonly command: string
  readonly startedAt: number
  readonly chunks: Buffer[]
  bytes: number
  truncated: boolean
  exit?: number
  doneAt?: number
  readonly done: Deferred.Deferred<void>
  readonly launchDone: Deferred.Deferred<void>
  launchSettled: boolean
  launchError?: string
  interruptionReason?: string
  fiber?: Fiber.Fiber<unknown, unknown>
}

export interface Interface {
  readonly start: (input: {
    readonly owner: string
    readonly callID?: string
    readonly command: ChildProcess.Command
    readonly commandText: string
    readonly maxOutputBytes: number
  }) => Effect.Effect<{ id: string }, JobLimitError | JobLaunchError>
  readonly wait: (id: string, owner: string, timeoutMs: number) => Effect.Effect<Snapshot, JobNotFoundError>
  readonly status: (id: string, owner: string) => Effect.Effect<Snapshot, JobNotFoundError>
  readonly stop: (identifier: string, owner: string, reason?: string) => Effect.Effect<Snapshot, JobNotFoundError>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/BashJobs") {}

const snapshot = (job: JobState): Snapshot => ({
  id: job.id,
  command: job.command,
  running: job.doneAt === undefined,
  elapsedMs: (job.doneAt ?? Date.now()) - job.startedAt,
  output: Buffer.concat(job.chunks).toString("utf8"),
  truncated: job.truncated,
  ...(job.exit !== undefined ? { exit: job.exit } : {}),
  ...(job.interruptionReason !== undefined
    ? { interrupted: true, interruptionReason: job.interruptionReason }
    : {}),
})

const rowSnapshot = (row: typeof BashJobTable.$inferSelect): Snapshot => ({
  id: row.id,
  command: row.command,
  running: false,
  elapsedMs: (row.time_done ?? row.time_started) - row.time_started,
  output: row.output,
  truncated: row.truncated,
  ...(row.exit !== null ? { exit: row.exit } : {}),
  ...(row.status === "interrupted" ? { interrupted: true } : {}),
})

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const appProcess = yield* AppProcess.Service
    const { db } = yield* Database.Service
    const relay = yield* KillRelayService
    const scope = yield* Effect.scope
    const jobs = new Map<string, JobState>()

    const purge = () => {
      const now = Date.now()
      for (const [id, job] of jobs)
        if (job.doneAt !== undefined && now - job.doneAt > FINISHED_JOB_TTL_MS) jobs.delete(id)
    }

    const findRow = (id: string, owner: string) =>
      db
        .select()
        .from(BashJobTable)
        .where(and(eq(BashJobTable.id, id), eq(BashJobTable.owner, owner)))
        .get()
        .pipe(
          Effect.orDie,
          Effect.flatMap((row) => (row ? Effect.succeed(row) : Effect.fail(new JobNotFoundError({ id })))),
        )

    const flushRow = (job: JobState) =>
      db
        .update(BashJobTable)
        .set({
          output: Buffer.concat(job.chunks).toString("utf8"),
          truncated: job.truncated,
          ...(job.doneAt !== undefined
            ? {
                status: job.interruptionReason === undefined ? ("done" as const) : ("interrupted" as const),
                time_done: job.doneAt,
                ...(job.exit !== undefined ? { exit: job.exit } : {}),
              }
            : {}),
        })
        .where(eq(BashJobTable.id, job.id))
        .run()
        // Durability is best-effort beside a live job — a flush failure must never kill it.
        .pipe(Effect.ignore)

    const start: Interface["start"] = Effect.fn("BashJobs.start")(function* (input) {
      purge()
      const active = [...jobs.values()].filter((job) => job.owner === input.owner && job.doneAt === undefined)
      if (active.length >= MAX_JOBS_PER_SESSION) return yield* new JobLimitError({ limit: MAX_JOBS_PER_SESSION })
      const done = yield* Deferred.make<void>()
      const launchDone = yield* Deferred.make<void>()
      const state: JobState = {
        id: "job_" + ascending(),
        owner: input.owner,
        callID: input.callID,
        command: input.commandText,
        startedAt: Date.now(),
        chunks: [],
        bytes: 0,
        truncated: false,
        done,
        launchDone,
        launchSettled: false,
      }
      jobs.set(state.id, state)
      yield* relay.register(
        state.id,
        input.owner,
        (reason) =>
          Effect.gen(function* () {
            if (state.doneAt !== undefined || !state.fiber) return
            state.interruptionReason = reason?.trim() || "The chat was cleared."
            yield* Fiber.interrupt(state.fiber)
          }),
      )
      yield* db
        .insert(BashJobTable)
        .values({
          id: state.id,
          owner: state.owner,
          command: state.command,
          status: "running",
          time_started: state.startedAt,
        })
        .run()
        .pipe(Effect.ignore)
      const runJob = Effect.gen(function* () {
        const handle = yield* appProcess.spawn(input.command)
        state.launchSettled = true
        yield* Deferred.succeed(state.launchDone, undefined)
        const consume = Stream.runForEach(handle.all, (chunk: Uint8Array) =>
          Effect.sync(() => {
            const remaining = input.maxOutputBytes - state.bytes
            if (remaining > 0)
              state.chunks.push(Buffer.from(remaining >= chunk.length ? chunk : chunk.slice(0, remaining)))
            state.bytes += chunk.length
            state.truncated = state.truncated || state.bytes > input.maxOutputBytes
          }),
        )
        const [, exit] = yield* Effect.all([consume, handle.exitCode], { concurrency: "unbounded" })
        state.exit = Number(exit)
      }).pipe(
        Effect.scoped,
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            if (!state.launchSettled) {
              state.launchError = Cause.pretty(cause)
              state.launchSettled = true
              Deferred.doneUnsafe(state.launchDone, Effect.void)
            }
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            state.doneAt = Date.now()
          }).pipe(
            Effect.andThen(Effect.suspend(() => flushRow(state))),
            Effect.ensuring(Effect.sync(() => Deferred.doneUnsafe(state.done, Effect.void))),
            Effect.ensuring(relay.unregister(state.id)),
          ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (state.launchSettled) return
            state.launchSettled = true
            Deferred.doneUnsafe(state.launchDone, Effect.void)
          }),
        ),
      )
      state.fiber = yield* runJob.pipe(Effect.forkIn(scope, { startImmediately: true }))
      yield* Deferred.await(state.launchDone)
      if (state.launchError) return yield* new JobLaunchError({ reason: state.launchError })
      yield* Effect.gen(function* () {
        let flushed = 0
        while (state.doneAt === undefined) {
          yield* Effect.race(Deferred.await(state.done), Effect.sleep(Duration.millis(FLUSH_INTERVAL_MS)))
          if (state.doneAt !== undefined) return
          if (state.bytes !== flushed) {
            flushed = state.bytes
            yield* flushRow(state)
          }
        }
      }).pipe(Effect.forkIn(scope, { startImmediately: true }))
      return { id: state.id }
    })

    const wait: Interface["wait"] = Effect.fn("BashJobs.wait")(function* (id, owner, timeoutMs) {
      const job = jobs.get(id)
      if (!job || job.owner !== owner) return rowSnapshot(yield* findRow(id, owner))
      yield* Effect.race(Deferred.await(job.done), Effect.sleep(Duration.millis(Math.max(0, timeoutMs))))
      return snapshot(job)
    })

    const status: Interface["status"] = Effect.fn("BashJobs.status")(function* (id, owner) {
      purge()
      const job = jobs.get(id)
      if (!job || job.owner !== owner) return rowSnapshot(yield* findRow(id, owner))
      return snapshot(job)
    })

    const stop: Interface["stop"] = Effect.fn("BashJobs.stop")(function* (identifier, owner, reason) {
      const direct = jobs.get(identifier)
      const job =
        direct?.owner === owner
          ? direct
          : [...jobs.values()].find((candidate) => candidate.owner === owner && candidate.callID === identifier)
      if (!job) {
        const row = yield* findRow(identifier, owner)
        if (row.status !== "running") return rowSnapshot(row)
        const now = Date.now()
        yield* db
          .update(BashJobTable)
          .set({ status: "interrupted", time_done: now })
          .where(and(eq(BashJobTable.id, row.id), eq(BashJobTable.status, "running")))
          .run()
          .pipe(Effect.ignore)
        return rowSnapshot({ ...row, status: "interrupted", time_done: now })
      }
      if (job.doneAt === undefined && job.fiber) {
        job.interruptionReason = reason?.trim() || "The command was stopped."
        yield* Fiber.interrupt(job.fiber)
      }
      yield* Deferred.await(job.done)
      return snapshot(job)
    })

    return Service.of({ start, wait, status, stop })
  }),
)

export const recover = (db: Database.Interface["db"]) =>
  Effect.gen(function* () {
    yield* db
      .update(BashJobTable)
      .set({ status: "interrupted" })
      .where(eq(BashJobTable.status, "running"))
      .run()
      .pipe(Effect.orDie)
    yield* db
      .delete(BashJobTable)
      .where(lt(BashJobTable.time_started, Date.now() - ROW_TTL_MS))
      .run()
      .pipe(Effect.orDie)
  })

export const recoveryLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* recover(db)
  }),
)

export const recoveryNode = makeGlobalNode({ name: "bash-jobs-recovery", layer: recoveryLayer, deps: [Database.node] })

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [AppProcess.node, Database.node, recoveryNode, killRelayNode],
})
