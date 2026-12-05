import { describe, expect } from "bun:test"
import { spawn } from "node:child_process"
import { Duration, Effect, Exit, Layer, Stream } from "effect"
import { ChildProcess } from "effect/unstable/process"
import fs from "node:fs"
import path from "node:path"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { AppProcess } from "@novaclaw/core/process"
import { BashJobs } from "@novaclaw/core/tool/bash-jobs"
import { KillRelayService, killRelayNode } from "@novaclaw/core/tool/bash-jobs"
import { BashJobTable } from "@novaclaw/core/tool/bash-jobs.sql"
import { tmpdirPath } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const LEAK_FIXTURE = path.join(import.meta.dir, "fixture/leak-child.ts")
const ORPHAN_FIXTURE = path.join(import.meta.dir, "fixture/process-job-tree.ts")

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}


const appProcess = Layer.succeed(
  AppProcess.Service,
  AppProcess.Service.of({
    spawn: () =>
      Effect.sync(() => ({
        all: Stream.fromIterable([Buffer.from("hello from the job\n")]),
        stdout: Stream.empty,
        stderr: Stream.empty,
        exitCode: Effect.succeed(0),
      })) as never,
    run: () => Effect.die("unused"),
  } as never),
)

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Database.node, BashJobs.node, killRelayNode]), [[AppProcess.node, appProcess]]),
)

const hangingProcess = Layer.succeed(
  AppProcess.Service,
  AppProcess.Service.of({
    spawn: () =>
      Effect.succeed({
        all: Stream.never,
        stdout: Stream.empty,
        stderr: Stream.empty,
        exitCode: Effect.never,
      }) as never,
    run: () => Effect.die("unused"),
  } as never),
)
const itHanging = testEffect(
  AppNodeBuilder.build(LayerNode.group([Database.node, BashJobs.node, killRelayNode]), [[AppProcess.node, hangingProcess]]),
)

const launchFailure = Layer.succeed(
  AppProcess.Service,
  AppProcess.Service.of({
    spawn: () => Effect.fail(new Error("ENOENT: renderer executable was not found")) as never,
    run: () => Effect.die("unused"),
  } as never),
)
const itLaunchFailure = testEffect(
  AppNodeBuilder.build(LayerNode.group([Database.node, BashJobs.node, killRelayNode]), [[AppProcess.node, launchFailure]]),
)

const command = { _tag: "StandardCommand" } as unknown as ChildProcess.Command

const itLive = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, BashJobs.node, killRelayNode])))

describe("BashJobs durability (live process)", () => {
  itLive.live(
    "the throttled flush lands output in the row while the job still runs",
    () =>
      Effect.gen(function* () {
        const bashJobs = yield* BashJobs.Service
        const { db } = yield* Database.Service
        const live = ChildProcess.make("bun", ["-e", "console.log('flushing'); await Bun.sleep(8000)"], {
          stdin: "ignore",
        })
        const { id } = yield* bashJobs.start({
          owner: "ses_live",
          command: live,
          commandText: "bun -e flush-probe",
          maxOutputBytes: 4096,
        })
        let row: typeof BashJobTable.$inferSelect | undefined
        for (let i = 0; i < 20; i++) {
          yield* Effect.sleep(Duration.millis(400))
          row = (yield* db.select().from(BashJobTable).all().pipe(Effect.orDie)).find((r) => r.id === id)
          if (row && row.status === "running" && row.output.includes("flushing")) break
        }
        expect(row?.status).toBe("running")
        expect(row?.output).toContain("flushing")
        const stopped = yield* bashJobs.stop(id, "ses_live")
        expect(stopped.running).toBe(false)
      }),
    20_000,
  )
})

describe("BashJobs stop reaches what the shell orphaned", () => {
  itLive.live(
    "stopping a job kills a grandchild whose own parent already exited",
    () =>
      Effect.gen(function* () {
        if (process.platform !== "win32") return
        const bashJobs = yield* BashJobs.Service
        const pidFile = path.join(tmpdirPath("bash-jobs-orphan"), "grandchild.pid")
        fs.mkdirSync(path.dirname(pidFile), { recursive: true })
        fs.rmSync(pidFile, { force: true })
        const script =
          `const c = Bun.spawn([process.execPath, ${JSON.stringify(ORPHAN_FIXTURE)}, "orphan", ${JSON.stringify(pidFile)}]);` +
          ` await c.exited; await Bun.sleep(30000)`
        const { id } = yield* bashJobs.start({
          owner: "ses_orphan",
          command: ChildProcess.make(process.execPath, ["-e", script], { stdin: "ignore" }),
          commandText: "orphan probe",
          maxOutputBytes: 4096,
        })
        let grandchild = 0
        for (let i = 0; i < 100 && !grandchild; i++) {
          yield* Effect.sleep(Duration.millis(100))
          grandchild = Number.parseInt(fs.existsSync(pidFile) ? fs.readFileSync(pidFile, "utf8") : "", 10) || 0
        }
        expect(grandchild).toBeGreaterThan(0)
        yield* Effect.sleep(Duration.millis(1_500))
        expect(alive(grandchild)).toBe(true)
        yield* bashJobs.stop(id, "ses_orphan")
        for (let i = 0; i < 100 && alive(grandchild); i++) yield* Effect.sleep(Duration.millis(50))
        const survived = alive(grandchild)
        if (survived) process.kill(grandchild, "SIGKILL")
        expect(survived).toBe(false)
      }),
    30_000,
  )
})

describe("BashJobs durability", () => {
  itHanging.effect("lists running jobs only for the requested session tree", () =>
    Effect.gen(function* () {
      const jobs = yield* BashJobs.Service
      const { db } = yield* Database.Service
      const root = yield* jobs.start({
        owner: "ses_root",
        command,
        commandText: "root command",
        maxOutputBytes: 4096,
      })
      const worker = yield* jobs.start({
        owner: "ses_worker",
        command,
        commandText: "worker command",
        maxOutputBytes: 4096,
      })
      const foreign = yield* jobs.start({
        owner: "ses_foreign",
        command,
        commandText: "foreign command",
        maxOutputBytes: 4096,
      })

      expect((yield* BashJobs.listRunning(db, ["ses_root", "ses_worker"])).map((job) => job.command).sort()).toEqual([
        "root command",
        "worker command",
      ])

      yield* jobs.stop(root.id, "ses_root")
      yield* jobs.stop(worker.id, "ses_worker")
      yield* jobs.stop(foreign.id, "ses_foreign")
    }),
  )

  itHanging.effect("a command stop resolves either the job id or the tool-call id, and records its reason", () =>
    Effect.gen(function* () {
      const jobs = yield* BashJobs.Service
      const { db } = yield* Database.Service
      const byJob = yield* jobs.start({
        owner: "ses_command_stop",
        callID: "call_by_job",
        command,
        commandText: "long command",
        maxOutputBytes: 4096,
      })
      const byCall = yield* jobs.start({
        owner: "ses_command_stop",
        callID: "call_by_call",
        command,
        commandText: "another command",
        maxOutputBytes: 4096,
      })
      expect(Exit.isFailure(yield* Effect.exit(jobs.stop(byJob.id, "ses_other_owner", "wrong one")))).toBe(true)
      const stoppedByJob = yield* jobs.stop(byJob.id, "ses_command_stop", "No longer needed")
      expect(stoppedByJob).toMatchObject({
        running: false,
        interrupted: true,
        interruptionReason: "No longer needed",
      })
      const stoppedByCall = yield* jobs.stop("call_by_call", "ses_command_stop", "Provider is down")
      expect(stoppedByCall).toMatchObject({
        running: false,
        interrupted: true,
        interruptionReason: "Provider is down",
      })
      const rows = yield* db.select().from(BashJobTable).all().pipe(Effect.orDie)
      expect(
        rows.filter((item) => item.owner === "ses_command_stop").every((item) => item.status === "interrupted"),
      ).toBe(true)
    }),
  )

  itLaunchFailure.effect("returns an OS process launch failure immediately with its cause", () =>
    Effect.gen(function* () {
      const bashJobs = yield* BashJobs.Service
      const before = Date.now()
      const error = yield* bashJobs
        .start({ owner: "ses_launch_failure", command, commandText: "missing-renderer", maxOutputBytes: 4096 })
        .pipe(Effect.flip)

      expect(error._tag).toBe("BashJobs.LaunchError")
      if (error._tag !== "BashJobs.LaunchError") throw new Error(`unexpected launch error: ${error._tag}`)
      expect(error.reason).toContain("ENOENT: renderer executable was not found")
      expect(Date.now() - before).toBeLessThan(500)
    }),
  )

  it.effect("write-through: a finished job lands as a done row with output and exit", () =>
    Effect.gen(function* () {
      const bashJobs = yield* BashJobs.Service
      const { db } = yield* Database.Service
      const { id } = yield* bashJobs.start({ owner: "ses_a", command, commandText: "echo hi", maxOutputBytes: 4096 })
      const done = yield* bashJobs.wait(id, "ses_a", 5_000)
      expect(done.running).toBe(false)
      expect(done.exit).toBe(0)

      const row = (yield* db.select().from(BashJobTable).all().pipe(Effect.orDie)).find((r) => r.id === id)!
      expect(row.status).toBe("done")
      expect(row.exit).toBe(0)
      expect(row.output).toContain("hello from the job")
      expect(row.command).toBe("echo hi")
    }),
  )

  it.effect("fallback: a row-only job reports its durable status; wrong owner reads not-found", () =>
    Effect.gen(function* () {
      const bashJobs = yield* BashJobs.Service
      const { db } = yield* Database.Service
      yield* db
        .insert(BashJobTable)
        .values({
          id: "job_evicted",
          owner: "ses_b",
          command: "sleep 999",
          status: "interrupted",
          output: "partial output",
          truncated: false,
          time_started: Date.now() - 60_000,
        })
        .run()
        .pipe(Effect.orDie)

      const fromRow = yield* bashJobs.status("job_evicted", "ses_b")
      expect(fromRow.running).toBe(false)
      expect(fromRow.interrupted).toBe(true)
      expect(fromRow.output).toBe("partial output")

      const stopped = yield* bashJobs.stop("job_evicted", "ses_b")
      expect(stopped.interrupted).toBe(true)

      const denied = yield* bashJobs.status("job_evicted", "ses_intruder").pipe(Effect.flip)
      expect(denied._tag).toBe("BashJobs.NotFoundError")
    }),
  )

  it.effect("recovery: running rows flip to interrupted; ancient rows are pruned", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* db
        .insert(BashJobTable)
        .values([
          {
            id: "job_stale_running",
            owner: "ses_c",
            command: "npm run dev",
            status: "running",
            output: "booting…",
            truncated: false,
            time_started: Date.now() - 5_000,
          },
          {
            id: "job_ancient",
            owner: "ses_c",
            command: "old",
            status: "done",
            output: "",
            truncated: false,
            time_started: Date.now() - BashJobs.ROW_TTL_MS - 1_000,
          },
        ])
        .run()
        .pipe(Effect.orDie)

      yield* BashJobs.recover(db)

      const rows = yield* db.select().from(BashJobTable).all().pipe(Effect.orDie)
      const stale = rows.find((r) => r.id === "job_stale_running")!
      expect(stale.status).toBe("interrupted")
      expect(stale.output).toBe("booting…")
      expect(rows.find((r) => r.id === "job_ancient")).toBeUndefined()
    }),
  )
})

describe("a running row whose process is gone is settled, not left as a phantom", () => {
  it.effect("stop settles a stale running row instead of reporting it untouched", () =>
    Effect.gen(function* () {
      const bashJobs = yield* BashJobs.Service
      const { db } = yield* Database.Service
      yield* db
        .insert(BashJobTable)
        .values({
          id: "job_orphan",
          owner: "ses_cleared",
          command: "find / -iname ghidra",
          status: "running",
          output: "partial",
          truncated: false,
          time_started: Date.now() - 60_000,
        })
        .run()
        .pipe(Effect.orDie)

      const stopped = yield* bashJobs.stop("job_orphan", "ses_cleared", "user stopped it")
      expect(stopped.running).toBe(false)
      expect(stopped.interrupted).toBe(true)

      const row = (yield* db.select().from(BashJobTable).all().pipe(Effect.orDie)).find((r) => r.id === "job_orphan")!
      expect(row.status).toBe("interrupted")
      expect(row.time_done).not.toBeNull()
      expect(yield* BashJobs.listRunning(db, ["ses_cleared"])).toEqual([])
    }),
  )

  it.effect("interruptSessions settles the named sessions' running rows and no other's", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const insert = (id: string, owner: string, status: "running" | "done" | "interrupted") =>
        db
          .insert(BashJobTable)
          .values({ id, owner, command: `cmd ${id}`, status, output: "", truncated: false, time_started: Date.now() })
          .run()
          .pipe(Effect.orDie)
      yield* insert("job_a1", "ses_a", "running")
      yield* insert("job_a2", "ses_a", "done")
      yield* insert("job_b1", "ses_b", "running")

      expect(yield* BashJobs.interruptSessions(db, ["ses_a"])).toBe(1)
      const rows = yield* db.select().from(BashJobTable).all().pipe(Effect.orDie)
      expect(rows.find((r) => r.id === "job_a1")!.status).toBe("interrupted")
      expect(rows.find((r) => r.id === "job_a2")!.status).toBe("done")
      expect(rows.find((r) => r.id === "job_b1")!.status).toBe("running")
    }),
  )
  it.effect("interruptSessions reaps the process a held row names, so a worker exit does not orphan it", () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
      detached: true,
    })
    child.unref()
    const pid = child.pid!
    return Effect.gen(function* () {
      const { db } = yield* Database.Service
      expect(alive(pid)).toBe(true)
      yield* db
        .insert(BashJobTable)
        .values({
          id: "job_held",
          owner: "ses_held",
          command: "leaky probe",
          status: "running",
          survivors: [pid],
          time_started: Date.now(),
        })
        .run()
        .pipe(Effect.orDie)

      expect(yield* BashJobs.interruptSessions(db, ["ses_held"])).toBe(1)
      for (let i = 0; i < 40 && alive(pid); i++) yield* Effect.sleep(Duration.millis(125))
      expect(alive(pid)).toBe(false)
      const row = (yield* db.select().from(BashJobTable).all().pipe(Effect.orDie)).find(
        (item) => item.id === "job_held",
      )!
      expect(row.status).toBe("interrupted")
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (alive(pid)) process.kill(pid)
        }),
      ),
    )
  })
})

describe("the kill relay reaches jobs the runner interrupt cannot", () => {
  itHanging.effect("stopOwner kills one owner's live jobs and settles their rows, leaving others running", () =>
    Effect.gen(function* () {
      const jobs = yield* BashJobs.Service
      const relay = yield* KillRelayService
      const { db } = yield* Database.Service
      const doomed = yield* jobs.start({ owner: "ses_doomed", command, commandText: "doomed build", maxOutputBytes: 4096 })
      const survivor = yield* jobs.start({ owner: "ses_live", command, commandText: "live server", maxOutputBytes: 4096 })

      expect(yield* relay.stopOwner("ses_doomed", "The chat was cleared.")).toBe(1)

      const killed = yield* jobs.status(doomed.id, "ses_doomed")
      expect(killed.running).toBe(false)
      expect(killed.interruptionReason).toBe("The chat was cleared.")
      expect((yield* jobs.status(survivor.id, "ses_live")).running).toBe(true)
      const rows = yield* db.select().from(BashJobTable).all().pipe(Effect.orDie)
      expect(rows.find((r) => r.id === doomed.id)!.status).toBe("interrupted")
      expect(rows.find((r) => r.id === survivor.id)!.status).toBe("running")
      expect(yield* relay.stopOwner("ses_doomed", "The chat was cleared.")).toBe(0)

      yield* jobs.stop(survivor.id, "ses_live")
    }),
  )

  itHanging.effect("a naturally finished job unregisters: stopOwner finds nothing to kill", () =>
    Effect.gen(function* () {
      const jobs = yield* BashJobs.Service
      const relay = yield* KillRelayService
      const done = yield* jobs.start({ owner: "ses_done", command, commandText: "quick task", maxOutputBytes: 4096 })
      yield* jobs.stop(done.id, "ses_done")
      expect(yield* relay.stopOwner("ses_done", "The chat was cleared.")).toBe(0)
    }),
  )
})

describe("a shell that leaves processes behind is not a finished job", () => {
  itLive.live(
    "the job stays running, the survivor is named, and stop reaps it",
    () => {
      const out = tmpdirPath("novaclaw-leak.json")
      let survivor = -1
      return Effect.gen(function* () {
        const bashJobs = yield* BashJobs.Service
        const { db } = yield* Database.Service
        const command = ChildProcess.make(process.execPath, [LEAK_FIXTURE, out], { stdin: "ignore" })
        const { id } = yield* bashJobs.start({
          owner: "ses_leak",
          command,
          commandText: "leaky probe",
          maxOutputBytes: 4096,
        })

        for (let i = 0; i < 50 && survivor < 0; i++) {
          yield* Effect.sleep(Duration.millis(100))
          if (fs.existsSync(out)) survivor = Number(fs.readFileSync(out, "utf8"))
        }
        expect(survivor).toBeGreaterThan(0)
        expect(alive(survivor)).toBe(true)

        let leaked = yield* bashJobs.wait(id, "ses_leak", 30_000)
        expect(leaked.running).toBe(true)
        expect(leaked.survivors).toEqual([survivor])
        const listed = (yield* BashJobs.listRunning(db, ["ses_leak"])).find((job) => job.id === id)
        expect(listed?.survivors).toEqual([survivor])

        const stopped = yield* bashJobs.stop(id, "ses_leak")
        expect(stopped.running).toBe(false)
        expect(stopped.interrupted).toBe(true)
        for (let i = 0; i < 40 && alive(survivor); i++) yield* Effect.sleep(Duration.millis(125))
        expect(alive(survivor)).toBe(false)

        const row = (yield* db.select().from(BashJobTable).all().pipe(Effect.orDie)).find(
          (item) => item.id === id,
        )!
        expect(row.status).toBe("interrupted")
        expect(yield* BashJobs.listRunning(db, ["ses_leak"])).toEqual([])
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (survivor > 0 && alive(survivor)) process.kill(survivor)
            fs.rmSync(out, { force: true })
          }),
        ),
      )
    },
    60_000,
  )
})
