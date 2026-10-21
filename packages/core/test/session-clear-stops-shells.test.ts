import { describe, expect } from "bun:test"
import { Duration, Effect, Layer, Stream } from "effect"
import { ChildProcess } from "effect/unstable/process"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { AgentV2 } from "@novaclaw/core/agent"
import { ProjectV2 } from "@novaclaw/core/project"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { SessionStore } from "@novaclaw/core/session/store"
import { AppProcess } from "@novaclaw/core/process"
import { BashJobs } from "@novaclaw/core/tool/bash-jobs"
import { BashJobTable } from "@novaclaw/core/tool/bash-jobs.sql"
import { testEffect } from "./lib/effect"

const projects = Layer.succeed(
  ProjectV2.Service,
  ProjectV2.Service.of({
    resolve: (directory) => Effect.succeed({ id: ProjectV2.ID.global, directory }),
  }),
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

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionProjector.node,
      SessionStore.node,
      SessionScheduler.node,
      SessionV2.node,
      BashJobs.node,
    ]),
    [
      [ProjectV2.node, projects],
      [SessionExecution.node, SessionExecution.noopLayer],
      [AppProcess.node, hangingProcess],
    ],
  ),
)

const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })
const rootAgent = AgentV2.ID.make("build")
const command = { _tag: "StandardCommand" } as unknown as ChildProcess.Command

describe("clearing a chat stops its live shell commands", () => {
  it.effect("session.remove kills the owning session's running job and settles its row", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const jobs = yield* BashJobs.Service
      const { db } = yield* Database.Service
      const created = yield* session.create({ location, agent: rootAgent })
      const started = yield* jobs.start({
        owner: created.id,
        command,
        commandText: "find / -iname ghidra",
        maxOutputBytes: 4096,
      })
      expect((yield* jobs.status(started.id, created.id)).running).toBe(true)

      yield* session.remove(created.id)

      const status = yield* jobs.status(started.id, created.id)
      expect(status.running).toBe(false)
      expect(status.interruptionReason).toBe("The chat was cleared.")
      const row = (yield* db.select().from(BashJobTable).all().pipe(Effect.orDie)).find((r) => r.id === started.id)!
      expect(row.status).toBe("interrupted")
      expect(row.time_done).not.toBeNull()
      expect(yield* BashJobs.listRunning(db, [created.id])).toEqual([])
    }),
  )

  it.effect("the kill is owner-scoped: a sibling chat's live job keeps running", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const jobs = yield* BashJobs.Service
      const cleared = yield* session.create({ location, agent: rootAgent })
      const kept = yield* session.create({ location, agent: AgentV2.ID.make("other") })
      const doomed = yield* jobs.start({
        owner: cleared.id,
        command,
        commandText: "doomed",
        maxOutputBytes: 4096,
      })
      const survivor = yield* jobs.start({
        owner: kept.id,
        command,
        commandText: "survivor server",
        maxOutputBytes: 4096,
      })

      yield* session.remove(cleared.id)

      expect((yield* jobs.status(doomed.id, cleared.id)).running).toBe(false)
      expect((yield* jobs.status(survivor.id, kept.id)).running).toBe(true)

      yield* jobs.stop(survivor.id, kept.id)
    }),
  )

  it.effect("archiving a chat stops its live commands too — the same invariant, the other door", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const jobs = yield* BashJobs.Service
      const created = yield* session.create({ location, agent: rootAgent })
      const started = yield* jobs.start({
        owner: created.id,
        command,
        commandText: "tail -f log",
        maxOutputBytes: 4096,
      })

      yield* session.setArchived({ sessionID: created.id, time: Date.now() })

      expect((yield* jobs.status(started.id, created.id)).running).toBe(false)
    }),
  )
})
