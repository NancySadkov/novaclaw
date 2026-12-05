import { describe, expect, test } from "bun:test"
import { FileSystem, Integration, Reference, Session, Workspace } from "../src"
import { EventManifest } from "../src/event-manifest"
import { SessionEvent } from "../src/session-event"
import { SessionTodo } from "../src/session-todo"
import { SessionRecordEvent } from "../src/session-record-event"
import { WorkspaceEvent } from "../src/workspace-event"

describe("public event manifest", () => {
  test("owns the complete public event surface", () => {
    expect({
      server: EventManifest.ServerDefinitions.length,
      all: EventManifest.Definitions.length,
      latest: EventManifest.Latest.size,
      durable: EventManifest.Durable.size,
      // 2026-09-08: durable compaction progress keeps its visible counter across navigation/restart.
      // 2026-09-09: agent.status.removed closes worker-list cleanup over the public stream.
      // 2026-09-14: +1 durable `session.next.exit.accepted`. It carries only session/message ids,
      // accepted result prose already present in the exit call, and a timestamp. It is served because
      // the transcript projector needs the exact accepted boundary live and after reconnect; it adds
      // no reach beyond the authenticated session event stream. `Completed` remains the distinct
      // process-terminal event.
      // 2026-09-14: +1 durable `session.next.prompt.cancelled`. A cancellation must survive replay
      // so every projection removes the same not-yet-promoted input instead of resurrecting a ghost.
      // 2026-09-17: -1 `session.next.prompt-override.switched`, retired with the per-session
      // system-prompt override. It also had a durable projection (the projector wrote the session
      // column), so `durable` drops with it.
      // 2026-10-11: +1 durable `session.next.compaction.granted` (all +1, durable +1). It marks the
      // instant a compaction pass is GIVEN a device seat, which is the only moment "the model is
      // reading it" becomes true; before it the audit row reads `queued`, so the transcript no longer
      // reports the instance's own admission queue as a model wait. It carries session/message ids and
      // a timestamp, and adds no reach beyond the authenticated session event stream.
      // 2026-10-22: -8 with the permission system: `session.next.mode.switched` and
      // `session.next.permission.changed` (both durable) and the legacy `permission.*` ruleset events
      // the package index re-exported (one durable). Access is now project + scratch folders, or full
      // access, so nothing about it is a session event.
      // 2026-11-29: +4 net (all +4, durable +2). `session.next.emotion.read` and `session.next.reacted`
      // are durable: the face/voice state and an emoji reaction must survive replay on the message
      // they belong to. `session.visceral.touched` and `session.visceral.acted` are live-only, and
      // `sprai.status.changed` became `novagarb.status.changed` with the studio's rename.
      // 2026-12-03: +1 durable `session.next.sounded`. A sound a colleague played stays on its
      // message to replay or save after reconnect; it carries a server file path the session's
      // owner can already read, and adds no reach beyond the authenticated session event stream.
    }).toEqual({ server: 92, all: 92, latest: 92, durable: 52 })
    expect(SessionRecordEvent.Definitions).toEqual([
      SessionRecordEvent.Created,
      SessionRecordEvent.Updated,
      SessionRecordEvent.Deleted,
      SessionRecordEvent.Error,
    ])
    expect(EventManifest.Durable.has("session.next.retried.1")).toBe(false)
  })

  test("uses canonical definitions for current public events", () => {
    expect(Session.Event).toBe(SessionEvent)
    expect(Session.Event.Definitions).toBe(SessionEvent.Definitions)
    expect(Workspace.Event).toBe(WorkspaceEvent)
    expect(Workspace.Event.Definitions).toBe(WorkspaceEvent.Definitions)
    expect(EventManifest.Latest.get("session.next.step.ended")).toBe(SessionEvent.Step.Ended)
    expect(EventManifest.Latest.get("todo.updated")).toBe(SessionTodo.Event.Updated)
    expect(FileSystem.Event.Definitions).toEqual([FileSystem.Event.Edited])
    expect(Integration.Event.Definitions).toEqual([Integration.Event.Updated, Integration.Event.ConnectionUpdated])
    expect(Reference.Event.Definitions).toEqual([Reference.Event.Updated])
    expect(EventManifest.Definitions).toContain(SessionRecordEvent.Error)
    expect(EventManifest.Latest.get("session.next.message.recorded")).toBe(SessionEvent.MessageRecorded)
    expect(EventManifest.Durable.get("session.next.message.recorded.1")).toBe(SessionEvent.MessageRecorded)
    expect(EventManifest.Durable.has("session.next.permission.changed.1")).toBe(false)
    expect(EventManifest.Durable.has("session.next.step.ended.1")).toBe(false)
    expect(EventManifest.Durable.get("session.next.step.ended.2")).toBe(SessionEvent.Step.Ended)
  })

  test("keeps only reconstructable stream fragments live-only", () => {
    const liveOnly = SessionEvent.Definitions.filter((definition) => definition.durable === undefined).map(
      (definition) => definition.type,
    )

    expect(liveOnly).toEqual([
      SessionEvent.Text.Delta.type,
      SessionEvent.Reasoning.Delta.type,
      SessionEvent.Tool.Input.Delta.type,
      SessionEvent.Compaction.Delta.type,
    ])
  })
})
