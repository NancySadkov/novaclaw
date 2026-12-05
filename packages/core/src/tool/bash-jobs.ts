export * as BashJobs from "./bash-jobs"


import { and, desc, eq, inArray, isNotNull, lt, ne } from "drizzle-orm"
import { Cause, Context, Data, Deferred, Duration, Effect, Fiber, Layer, Stream } from "effect"
import type { ChildProcess } from "effect/unstable/process"
import { ascending } from "@novaclaw/schema/identifier"
import { Database } from "../database/database"
import { makeGlobalNode, makeLocationNode } from "../effect/app-node"
import { AppProcess } from "../process"
import { ChildLiveness } from "../util/child-liveness"
import { descendantsOf, killTree, processSnapshot } from "../util/kill-tree"
import { ProcessJob } from "../util/process-job"
import { BashJobTable } from "./bash-jobs.sql"

export const MAX_JOBS_PER_SESSION = 5
export const FINISHED_JOB_TTL_MS = 10 * 60 * 1_000
export const ROW_TTL_MS = 7 * 24 * 60 * 60 * 1_000
export const SURVIVOR_SAMPLE_MS = 5_000
export const SURVIVOR_FIRST_SAMPLE_MS = 1_000
export const SURVIVOR_POLL_MS = 1_000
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
  readonly survivors?: readonly number[]
  readonly pid?: number
}

export interface Ended {
  readonly id: string
  readonly sessionID: string
  readonly command: string
  readonly pid?: number
  readonly exit?: number
  readonly interrupted: boolean
  readonly elapsedMs: number
  readonly output: string
}

export const endedUntold = (db: Database.Interface["db"]): Effect.Effect<readonly Ended[]> =>
  db
    .select()
    .from(BashJobTable)
    .where(and(eq(BashJobTable.notify, true), eq(BashJobTable.notified, false), ne(BashJobTable.status, "running")))
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          id: row.id,
          sessionID: row.owner,
          command: row.command,
          ...(row.pid === null ? {} : { pid: row.pid }),
          ...(row.exit === null ? {} : { exit: row.exit }),
          interrupted: row.status === "interrupted",
          elapsedMs: (row.time_done ?? row.time_started) - row.time_started,
          output: row.output,
        })),
      ),
      Effect.orElseSucceed(() => []),
    )

export const told = (db: Database.Interface["db"], id: string): Effect.Effect<void> =>
  db.update(BashJobTable).set({ notified: true }).where(eq(BashJobTable.id, id)).run().pipe(Effect.ignore)

export interface RunningJob {
  readonly id: string
  readonly sessionID: string
  readonly command: string
  readonly startedAt: number
  readonly survivors?: readonly number[]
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
      survivors: BashJobTable.survivors,
    })
    .from(BashJobTable)
    .where(and(eq(BashJobTable.status, "running"), inArray(BashJobTable.owner, sessionIDs)))
    .orderBy(desc(BashJobTable.time_started))
    .all()
    .pipe(Effect.orDie)
  return rows.map(({ survivors, ...job }): RunningJob =>
    survivors === null ? job : { ...job, survivors },
  )
})

export const interruptSessions = Effect.fn("BashJobs.interruptSessions")(function* (
  db: Database.Interface["db"],
  sessionIDs: readonly string[],
) {
  if (sessionIDs.length === 0) return 0
  const leaked = yield* db
    .select({ survivors: BashJobTable.survivors })
    .from(BashJobTable)
    .where(
      and(
        eq(BashJobTable.status, "running"),
        isNotNull(BashJobTable.survivors),
        inArray(BashJobTable.owner, sessionIDs),
      ),
    )
    .all()
    .pipe(Effect.orDie)
  for (const row of leaked)
    for (const pid of row.survivors ?? [])
      if (ChildLiveness.alive(pid)) yield* Effect.promise(() => killTree(pid))
  const now = Date.now()
  const settled = yield* db
    .update(BashJobTable)
    .set({ status: "interrupted", time_done: now, survivors: null })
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
  readonly seen: Set<number>
  bytes: number
  truncated: boolean
  exit?: number
  doneAt?: number
  survivors: number[]
  shellExited: boolean
  readonly done: Deferred.Deferred<void>
  readonly shellDone: Deferred.Deferred<void>
  readonly launchDone: Deferred.Deferred<void>
  launchSettled: boolean
  launchError?: string
  interruptionReason?: string
  pid?: number
  fiber?: Fiber.Fiber<unknown, unknown>
  contained?: ProcessJob.Contained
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
  readonly tellWhenDone: (id: string, owner: string) => Effect.Effect<void>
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
  ...(job.survivors.length > 0 ? { survivors: [...job.survivors] } : {}),
  ...(job.pid !== undefined ? { pid: job.pid } : {}),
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
  ...(row.survivors !== null && row.survivors.length > 0 ? { survivors: row.survivors } : {}),
  ...(row.pid !== null ? { pid: row.pid } : {}),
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
        if (job.doneAt !== undefined && now - job.doneAt > FINISHED_JOB_TTL_MS) {
          job.contained?.close()
          jobs.delete(id)
        }
    }
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const job of jobs.values()) job.contained?.close()
      }),
    )

    let reading: Promise<ReadonlyMap<number, number> | undefined> | undefined
    const processParents = () =>
      Effect.promise(() => {
        reading ??= processSnapshot().then((snapshot) => (snapshot.available ? snapshot.parents : undefined))
        const current = reading
        return current.finally(() => {
          if (reading === current) reading = undefined
        })
      }).pipe(Effect.catchCause(() => Effect.succeed(undefined)))

    const aliveNow = (ids: Iterable<number>) => [...ids].filter((pid) => ChildLiveness.alive(pid))

    const settle = (job: JobState) =>
      Effect.suspend(() => {
        if (job.doneAt !== undefined) return Effect.void
        job.survivors = []
        job.doneAt = Date.now()
        return flushRow(job).pipe(
          Effect.ensuring(Effect.sync(() => Deferred.doneUnsafe(job.done, Effect.void))),
          Effect.ensuring(relay.unregister(job.id)),
        )
      })

    const trackDescendants = (job: JobState, rootPid: number) =>
      Effect.gen(function* () {
        let first = true
        while (job.doneAt === undefined && !job.shellExited) {
          yield* Effect.sleep(Duration.millis(first ? SURVIVOR_FIRST_SAMPLE_MS : SURVIVOR_SAMPLE_MS))
          first = false
          if (job.doneAt !== undefined || job.shellExited) return
          const parents = yield* processParents()
          if (parents === undefined) continue
          for (const pid of [...job.seen]) if (!ChildLiveness.alive(pid)) job.seen.delete(pid)
          for (const pid of descendantsOf(rootPid, parents)) job.seen.add(pid)
        }
      })

    const watchSurvivors = (job: JobState) =>
      Effect.gen(function* () {
        while (job.doneAt === undefined && aliveNow(job.survivors).length > 0)
          yield* Effect.sleep(Duration.millis(SURVIVOR_POLL_MS))
        yield* settle(job)
      })

    const survivorsOf = (job: JobState) => {
      const survivors = aliveNow(job.seen)
      if (survivors.length === 0) return settle(job)
      job.survivors = survivors
      return flushRow(job).pipe(Effect.andThen(watchSurvivors(job).pipe(Effect.forkIn(scope))))
    }

    const finishShell = (job: JobState) =>
      Effect.suspend(() => {
        job.shellExited = true
        const settled =
          job.doneAt !== undefined
            ? Effect.void
            : job.interruptionReason !== undefined
              ? settle(job)
              : survivorsOf(job)
        return settled.pipe(
          Effect.ensuring(Effect.sync(() => Deferred.doneUnsafe(job.shellDone, Effect.void))),
        )
      })

    const terminate = (job: JobState, reason: string) =>
      Effect.gen(function* () {
        if (job.doneAt !== undefined) return
        job.interruptionReason = reason
        job.contained?.terminate()
        const targets = aliveNow(new Set([...job.seen, ...job.survivors]))
        yield* Effect.forEach(targets, (pid) => Effect.promise(() => killTree(pid)), {
          concurrency: "unbounded",
          discard: true,
        })
        job.survivors = []
        job.seen.clear()
        if (job.fiber !== undefined) yield* Fiber.interrupt(job.fiber)
        yield* settle(job)
      })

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
          survivors: job.survivors.length > 0 ? [...job.survivors] : null,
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
      const shellDone = yield* Deferred.make<void>()
      const launchDone = yield* Deferred.make<void>()
      const state: JobState = {
        id: "job_" + ascending(),
        owner: input.owner,
        callID: input.callID,
        command: input.commandText,
        startedAt: Date.now(),
        chunks: [],
        seen: new Set(),
        bytes: 0,
        truncated: false,
        survivors: [],
        shellExited: false,
        done,
        shellDone,
        launchDone,
        launchSettled: false,
      }
      jobs.set(state.id, state)
      yield* relay.register(state.id, input.owner, (reason) =>
        terminate(state, reason?.trim() || "The chat was cleared."),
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
        if (handle.pid !== undefined) state.contained = ProcessJob.contain(handle.pid)
        if (handle.pid !== undefined) {
          state.pid = handle.pid
          yield* db.update(BashJobTable).set({ pid: handle.pid }).where(eq(BashJobTable.id, state.id)).run().pipe(Effect.ignore)
        }
        state.launchSettled = true
        if (handle.pid !== undefined)
          yield* trackDescendants(state, handle.pid).pipe(Effect.forkIn(scope, { startImmediately: true }))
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
        Effect.ensuring(finishShell(state)),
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
      yield* Effect.race(Deferred.await(job.shellDone), Effect.sleep(Duration.millis(Math.max(0, timeoutMs))))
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
        for (const pid of row.survivors ?? [])
          if (ChildLiveness.alive(pid)) yield* Effect.promise(() => killTree(pid))
        const now = Date.now()
        yield* db
          .update(BashJobTable)
          .set({ status: "interrupted", time_done: now, survivors: null })
          .where(and(eq(BashJobTable.id, row.id), eq(BashJobTable.status, "running")))
          .run()
          .pipe(Effect.ignore)
        return rowSnapshot({ ...row, status: "interrupted", time_done: now, survivors: null })
      }
      if (job.doneAt === undefined) yield* terminate(job, reason?.trim() || "The command was stopped.")
      yield* Deferred.await(job.done)
      return snapshot(job)
    })

    const tellWhenDone: Interface["tellWhenDone"] = (id, owner) =>
      db
        .update(BashJobTable)
        .set({ notify: true })
        .where(and(eq(BashJobTable.id, id), eq(BashJobTable.owner, owner)))
        .run()
        .pipe(Effect.ignore)

    return Service.of({ start, wait, status, stop, tellWhenDone })
  }),
)

export const recover = (db: Database.Interface["db"]) =>
  Effect.gen(function* () {
    yield* db
      .update(BashJobTable)
      .set({ status: "interrupted", survivors: null })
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
