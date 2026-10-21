import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Effect, Logger, References } from "effect"
import {
  ATTRIBUTE_CLASSES,
  CORRELATION_ATTRIBUTES,
  correlationFault,
  derivedContent,
  egressSafe,
  encodeList,
  isCorrelatorShaped,
  LIST_MAX_ITEMS,
  messageFault,
  EVENTS,
  type EventDeclaration,
  type EventKey,
  keyFault,
  keys,
  KEY_GRAMMAR,
  mayEgress,
  RESERVED_ATTRIBUTES,
  subsystemOf,
  SUBSYSTEMS,
} from "@novaclaw/schema/log-events"
import { Log } from "@novaclaw/schema/log"
import { Logging } from "@novaclaw/core/observability/logging"


const ROOT = path.resolve(import.meta.dir, "..", "..", "..")

const declarations = Object.entries(EVENTS) as ReadonlyArray<readonly [EventKey, EventDeclaration]>

const ANCHOR: EventDeclaration = {
  level: "info",
  message: "watcher backend",
  attributes: {},
  content: "none",
  file: "packages/core/src/filesystem/watcher.ts",
}

const SOURCE_PATH = path.join(ROOT, "packages/schema/src/log-events.ts")
const SOURCE = fs.readFileSync(SOURCE_PATH, "utf8")

describe("the sweep reached something", () => {
  test("the key set and the subsystem set are both non-trivial", () => {
    expect(declarations.length).toBeGreaterThanOrEqual(10)
    expect(Object.keys(SUBSYSTEMS).length).toBeGreaterThanOrEqual(5)
    expect(keys().length).toBe(declarations.length)
    expect(fs.existsSync(SOURCE_PATH)).toBe(true)
    expect(SOURCE.length).toBeGreaterThan(5000)
  })

  test("the key list is sorted and free of duplicates", () => {
    const sorted = keys()
    expect(new Set(sorted).size).toBe(sorted.length)
    expect([...sorted].sort()).toEqual([...sorted])
  })
})

describe("every key is well formed, and the subsystem is a parsed field", () => {
  test("no declared key breaks the grammar or names an undeclared subsystem", () => {
    expect(declarations.map(([key]) => keyFault(key)).filter((fault) => fault !== undefined)).toEqual([])
  })

  test("subsystemOf returns a DECLARED subsystem for every key — 3b's prefix match is sound", () => {
    expect(declarations.filter(([key]) => !(subsystemOf(key) in SUBSYSTEMS)).map(([key]) => key)).toEqual([])
  })

  test("every declared subsystem is REACHED by at least one key", () => {
    const used = new Set(declarations.map(([key]) => subsystemOf(key)))
    expect(Object.keys(SUBSYSTEMS).filter((name) => !used.has(name as never))).toEqual([])
  })

  test("the grammar actually bites (negative control)", () => {
    expect(keyFault("mcp.server")).toContain("not subsystem.object.action")
    expect(keyFault("mcp.server.spawn.failed.again")).toContain("not subsystem.object.action")
    expect(keyFault("mcp.Server.spawn")).toContain("not subsystem.object.action")
    expect(keyFault("mcp.server_spawn.start")).toContain("not subsystem.object.action")
    expect(keyFault("mcp..spawn")).toContain("not subsystem.object.action")
    expect(keyFault("notasubsystem.beacon.send")).toContain("not a declared subsystem")
    expect(keyFault("mcp.server.spawn")).toBeUndefined()
    expect(keyFault("mcp.server.spawn.failed")).toBeUndefined()
    expect(KEY_GRAMMAR.test("mcp.server.spawn.failed")).toBe(true)
    expect(subsystemOf("notasubsystem.beacon.send")).toBeUndefined()
    expect(subsystemOf("mcp.server.spawn")).toBe("mcp")
  })
})

describe("attributes cannot shadow the line's own columns", () => {
  const shadowing = (entries: ReadonlyArray<readonly [string, EventDeclaration]>) =>
    entries.flatMap(([key, declaration]) =>
      Object.keys(declaration.attributes)
        .filter((name) => RESERVED_ATTRIBUTES.includes(name))
        .map(
          (name) =>
            `${key} declares an attribute named "${name}", which is already a column on the log line. ` +
            `It would appear TWICE and break naive parsing — namespace it (e.g. "${subsystemOf(key)}.${name}").`,
        ),
    )

  test("no declared attribute reuses a reserved column", () => {
    expect(shadowing(declarations)).toEqual([])
  })

  test("the shadow check bites (negative control)", () => {
    const synthetic: EventDeclaration = {
      level: "info",
      message: "MCP server log",
      attributes: { server: "id", level: "id" },
      content: "none",
      file: "packages/novaclaw/src/mcp/index.ts",
    }
    expect(shadowing([["mcp.server.output", synthetic]])).toEqual([
      'mcp.server.output declares an attribute named "level", which is already a column on the log line. ' +
        'It would appear TWICE and break naive parsing — namespace it (e.g. "mcp.level").',
    ])
    expect(shadowing([["mcp.server.output", { ...synthetic, attributes: { "mcp.level": "id" } }]])).toEqual([])
  })

  test("every attribute class is one the value table knows", () => {
    const unknown = declarations.flatMap(([key, declaration]) =>
      Object.entries(declaration.attributes)
        .filter(([, name]) => !(name in ATTRIBUTE_CLASSES))
        .map(([field, name]) => `${key}.${field} is class "${name}", which is not declared`),
    )
    expect(unknown).toEqual([])
  })
})

describe("redaction is in the record, and it cannot drift from the attributes", () => {
  const drifted = (entries: ReadonlyArray<readonly [string, EventDeclaration]>) =>
    entries
      .filter(([, declaration]) => derivedContent(declaration) !== declaration.content)
      .map(
        ([key, declaration]) =>
          `${key} declares content:"${declaration.content}" but its attributes imply ` +
          `"${derivedContent(declaration)}" — fix whichever is wrong, deliberately.`,
      )

  test("no key's declared content class disagrees with its own fields", () => {
    expect(drifted(declarations)).toEqual([])
  })

  test("the content check bites (negative control)", () => {
    const contentFree: EventDeclaration = {
      level: "warn",
      message: "MCP connection closed",
      attributes: { server: "id" },
      content: "none",
      file: "packages/novaclaw/src/mcp/index.ts",
    }
    expect(drifted([["mcp.connection.close", contentFree]])).toEqual([])
    const withUserText: EventDeclaration = { ...contentFree, attributes: { server: "id", detail: "text" } }
    expect(drifted([["mcp.connection.close", withUserText]])).toEqual([
      'mcp.connection.close declares content:"none" but its attributes imply "user" — fix whichever is wrong, deliberately.',
    ])
    expect(drifted([["mcp.connection.close", { ...contentFree, attributes: { dir: "path" } }]])).toHaveLength(1)
  })

  test("mayEgress answers from the declaration, not from a scrubber", () => {
    expect(mayEgress("mcp.connection.close")).toBe(true)
    expect(mayEgress("mcp.server.output")).toBe(false)
    expect(mayEgress("session.drain.exit")).toBe(false)
    expect(mayEgress("session.message.decode.failed")).toBe(false)
    expect(mayEgress("workspace.sync.replay.ok")).toBe(false)
    expect(mayEgress("pty.session.exit")).toBe(false)
    expect(mayEgress("session.compaction.prune.planned")).toBe(true)
    expect(mayEgress("git.tree.diff.truncated")).toBe(true)
    expect(mayEgress("credential.setting.unreadable")).toBe(false)
    expect(mayEgress("config.file.load")).toBe(false)
    expect(mayEgress("resource.headroom.measure.failed")).toBe(false)
    expect(mayEgress("messenger.discord.backfill.truncated")).toBe(false)
    expect(mayEgress("messenger.operator.notice.failed")).toBe(false)
    expect(mayEgress("messenger.store.read.failed")).toBe(false)
    const leaks = declarations
      .filter(([key]) => mayEgress(key))
      .flatMap(([key, declaration]) =>
        Object.entries(declaration.attributes)
          .filter(([, name]) => !egressSafe(name))
          .map(([field]) => `${key}.${field}`),
      )
    expect(leaks).toEqual([])
  })

  test("compaction's anchored decision is numeric, closed-vocabulary, and local-only", () => {
    const declaration = EVENTS["session.compaction.threshold"]
    expect(declaration.attributes).toMatchObject({
      "compaction.estimate.mode": "id",
      "compaction.heuristic": "count",
      "compaction.anchor.reported": "count",
      "compaction.anchor.heuristic": "count",
      "compaction.anchor.delta": "count",
      "compaction.anchor.growth": "count",
      "compaction.anchor.low-confidence": "flag",
      "compaction.anchor.fallback": "id",
      "compaction.prefix-cache.retention": "count",
    })
    expect(derivedContent(declaration)).toBe("correlated")
    expect(mayEgress("session.compaction.threshold")).toBe(false)
    expect(Object.values(declaration.attributes)).not.toContain("text")
    expect(Object.values(declaration.attributes)).not.toContain("path")
    expect(Object.values(declaration.attributes)).not.toContain("fault")
    expect(Object.values(declaration.attributes)).not.toContain("list")
  })

})

describe("correlation ids are first-class, and their class is decided in ONE place", () => {
  const misclassified = (entries: ReadonlyArray<readonly [string, EventDeclaration]>) =>
    entries.flatMap(([key, declaration]) =>
      Object.entries(declaration.attributes).flatMap(([name, cls]) => {
        const fault = correlationFault(name, cls)
        return fault === undefined ? [] : [`${key}: ${fault}`]
      }),
    )

  test("no declared attribute disagrees with the correlation vocabulary", () => {
    expect(misclassified(declarations)).toEqual([])
  })

  test("the vocabulary is REACHED — every listed name is actually declared somewhere", () => {
    const declared = new Set(declarations.flatMap(([, d]) => Object.keys(d.attributes)))
    expect(Object.keys(CORRELATION_ATTRIBUTES).filter((name) => !declared.has(name))).toEqual([])
    expect(Object.keys(CORRELATION_ATTRIBUTES).length).toBeGreaterThanOrEqual(10)
  })

  test("a session id is the SAME name everywhere — the rename it forced was a real duplicate", () => {
    const names = new Set(declarations.flatMap(([, d]) => Object.keys(d.attributes)))
    expect(names.has("session.id")).toBe(true)
    expect(names.has("storage.session")).toBe(false)
    expect(names.has("storage.message")).toBe(false)
  })

  test("🔴 a session id does NOT egress, and every event carrying one is refused", () => {
    const correlators = new Set(
      Object.entries(CORRELATION_ATTRIBUTES)
        .filter(([, cls]) => cls === "correlate")
        .map(([name]) => name),
    )
    const carrying = declarations.filter(([, d]) => Object.keys(d.attributes).some((name) => correlators.has(name)))
    expect(carrying.length).toBeGreaterThan(50)
    expect(carrying.filter(([key]) => mayEgress(key)).map(([key]) => key)).toEqual([])
    expect(egressSafe("correlate")).toBe(false)
    expect(ATTRIBUTE_CLASSES.correlate.content).toBe("correlated")
  })

  test("`correlated` is a REAL third rung, not a synonym for `user`", () => {
    const counts = { none: 0, correlated: 0, user: 0 }
    for (const [, declaration] of declarations) counts[declaration.content] += 1
    expect(counts.correlated).toBeGreaterThan(20)
    expect(counts.none).toBeGreaterThan(20)
    expect(counts.user).toBeGreaterThan(20)
    expect(derivedContent({ ...ANCHOR, attributes: { "session.id": "correlate" } })).toBe("correlated")
    expect(derivedContent({ ...ANCHOR, attributes: { "session.id": "correlate", detail: "text" } })).toBe("user")
    expect(derivedContent({ ...ANCHOR, attributes: { count: "count" } })).toBe("none")
    expect(derivedContent({ ...ANCHOR, attributes: {} })).toBe("none")
  })

  test("the correlation check bites in BOTH directions (negative control)", () => {
    expect(misclassified([["session.drain.exit", { ...ANCHOR, attributes: { "session.id": "id" } }]])).toEqual([
      'session.drain.exit: "session.id" is class "id" here but CORRELATION_ATTRIBUTES says "correlate". ' +
        "A correlation id has ONE class, decided there.",
    ])
    expect(misclassified([["session.drain.exit", { ...ANCHOR, attributes: { "turn.id": "id" } }]])).toHaveLength(1)
    expect(misclassified([["session.drain.exit", { ...ANCHOR, attributes: { "agent.session": "id" } }]])).toHaveLength(
      1,
    )
    expect(misclassified([["session.drain.exit", { ...ANCHOR, attributes: { "kb.hash.short": "id" } }]])).toHaveLength(
      1,
    )
    expect(misclassified([["session.drain.exit", { ...ANCHOR, attributes: { "session.cause": "fault" } }]])).toEqual([])
    expect(misclassified([["session.drain.exit", { ...ANCHOR, attributes: { "mcp.level": "id" } }]])).toEqual([])
    expect(isCorrelatorShaped("workspace.id")).toBe(true)
    expect(isCorrelatorShaped("session.hash.expected")).toBe(true)
    expect(isCorrelatorShaped("question.request")).toBe(true)
    expect(isCorrelatorShaped("session.tool.calls")).toBe(false)
    expect(isCorrelatorShaped("mcp.level")).toBe(false)
  })

  test("an ordinal is deliberately NOT a correlator, and it is written down", () => {
    expect(CORRELATION_ATTRIBUTES.step).toBe("count")
    expect(egressSafe("count")).toBe(true)
    expect(CORRELATION_ATTRIBUTES.ref).toBe("id")
    expect(CORRELATION_ATTRIBUTES["instance.event.id"]).toBe("id")
  })
})

describe("a declared message is a CONSTANT — which is what keeps ids out of it", () => {
  test("no declared message interpolates a value", () => {
    expect(
      declarations.flatMap(([key, d]) => {
        const fault = messageFault(d.message)
        return fault === undefined ? [] : [`${key}: ${fault}`]
      }),
    ).toEqual([])
  })

  test("the message check bites (negative control)", () => {
    expect(messageFault("discord: caught up ${count} missed messages in ${channel}")).toContain("${")
    expect(messageFault("session %s failed")).toContain("%s")
    expect(messageFault("removed {} paths")).toContain("{}")
    expect(messageFault("watcher backend")).toBeUndefined()
    expect(messageFault("config paths were removed")).toBeUndefined()
    expect(messageFault("the $PATH variable is unset")).toBeUndefined()
  })
})

describe("the key set is MEASURED against the tree, not invented", () => {
  const anchorOf = (declaration: EventDeclaration, key: string, root: string): "message" | "key" | undefined => {
    const full = path.join(root, declaration.file)
    if (!fs.existsSync(full)) return undefined
    const text = fs.readFileSync(full, "utf8")
    if (text.includes(JSON.stringify(declaration.message))) return "message"
    return text.includes(JSON.stringify(key)) ? "key" : undefined
  }

  const unanchored = (entries: ReadonlyArray<readonly [string, EventDeclaration]>, root: string) =>
    entries
      .filter(([key, declaration]) => anchorOf(declaration, key, root) === undefined)
      .map(
        ([key, declaration]) =>
          `${key} cites ${declaration.file}, which contains neither the literal ` +
          `${JSON.stringify(declaration.message)} nor ${JSON.stringify(key)}. Either the call site moved, ` +
          "the message was reworded without the declaration following it, or the key was declared for an " +
          "event nothing emits.",
      )

  test("every declared key points at a live call site", () => {
    expect(unanchored(declarations, ROOT)).toEqual([])
  })

  test("the anchor check bites (negative control)", () => {
    const absent: EventDeclaration = {
      level: "info",
      message: "a sentence no file contains",
      attributes: {},
      content: "none",
      file: "packages/novaclaw/src/mcp/index.ts",
    }
    expect(unanchored([["mcp.server.spawn", absent]], ROOT)).toHaveLength(1)
    expect(anchorOf(absent, "mcp.server.spawn", ROOT)).toBeUndefined()
    expect(unanchored([["mcp.server.spawn", { ...absent, file: "packages/no/such/file.ts" }]], ROOT)).toHaveLength(1)
    expect(anchorOf(EVENTS["mcp.connection.close"], "mcp.connection.close", ROOT)).toBe("key")
    const sentinel = "zz" + "-no-such-" + "sentence"
    expect(
      anchorOf(
        { ...absent, message: sentinel, file: "packages/core/test/log-events.test.ts" },
        "mcp.connection.close",
        ROOT,
      ),
    ).toBe("key")
  })

  test("no key is declared twice in the source text", () => {
    const duplicated = keys().filter((key) => SOURCE.split(`"${key}": {`).length > 2)
    expect(duplicated).toEqual([])
    expect(SOURCE.split('level: "info"').length).toBeGreaterThan(2)
  })
})


function lines<E>(effect: Effect.Effect<void, E>, level: "Debug" | "Info" = "Info"): string[] {
  const captured: string[] = []
  const capture = Logger.map(Logging.formatter("testrun0"), (line) => {
    captured.push(line)
  })
  Effect.runSync(
    effect.pipe(
      Effect.provide(Logger.layer([capture], { mergeWithExisting: false })),
      Effect.provideService(References.MinimumLogLevel, level),
    ) as Effect.Effect<void>,
  )
  return captured
}

const columns = (line: string): string[] =>
  (line.match(/(?:^| )([A-Za-z][\w.]*)=/g) ?? []).map((match) => match.trim().slice(0, -1))

describe("a keyed record lands in the SAME line as every other log record", () => {
  test("the line carries event=, keeps message= verbatim, and flattens the attributes", () => {
    const [line] = lines(
      Log.event("filesystem.watcher.start", {
        directory: "/home/nancy/my project",
        platform: "win32",
        backend: "windows",
      }),
    )
    expect(line).toBeDefined()
    expect(line).toContain("event=filesystem.watcher.start")
    expect(line).toContain('message="watcher backend"')
    expect(line).toContain("platform=win32")
    expect(line).toContain("backend=windows")
    expect(line).toContain('directory="/home/nancy/my project"')
    expect(line.startsWith("timestamp=")).toBe(true)
    expect(line).toContain("level=INFO")
    expect(line).toContain("run=testrun0")
  })

  test("the key sits in a fixed column, right after run=", () => {
    const [line] = lines(
      Log.event("session.finish.shells.restart", { "session.id": "s", "session.shells.running": 12 }),
    )
    expect(columns(line ?? "").slice(0, 5)).toEqual(["timestamp", "level", "run", "event", "message"])
    expect(line).toContain("session.shells.running=12")
  })

  test("the DECLARED level is the level that is emitted", () => {
    expect(lines(Log.event("mcp.connection.close", { server: "searxng" }))[0]).toContain("level=WARN")
    expect(
      lines(Log.event("server.request.fail", { ref: "err_1", "server.error": "x", "server.cause": "y" }))[0],
    ).toContain("level=ERROR")
    expect(
      lines(Log.event("session.finish.shells.restart", { "session.id": "s", "session.shells.running": 1 }))[0],
    ).toContain("level=INFO")
  })

  test("the two unrelated `failed` sites are finally distinguishable", () => {
    const server = lines(
      Log.event("server.request.fail", { ref: "err_1", "server.error": "e", "server.cause": "c" }),
    )[0]
    const format = lines(
      Log.event("format.file.format.failed", {
        "format.file": "a.ts",
        "format.command": ["prettier", "a.ts"],
        "format.environment": ["PRIVATE_TOKEN=secret"],
      }),
    )[0]
    expect(server).toContain("message=failed")
    expect(format).toContain("message=failed")
    expect(server).toContain("event=server.request.fail")
    expect(format).toContain("event=format.file.format.failed")
    expect(subsystemOf("server.request.fail")).toBe("server")
    expect(subsystemOf("format.file.format.failed")).toBe("format")
    expect(mayEgress("format.file.format.failed")).toBe(false)
  })

  test("a keyed line has NO duplicate column — and the raw path does (negative control)", () => {
    const keyed = lines(
      Log.event("mcp.server.output", { server: "s", "mcp.logger": "l", "mcp.level": "error", "mcp.data": "hi" }),
    )[0]
    const seen = columns(keyed ?? "")
    expect(new Set(seen).size).toBe(seen.length)
    expect(keyed).toContain("mcp.level=error")
    const raw = lines(Effect.logInfo("first", "second"))[0]
    expect(columns(raw ?? "").filter((name) => name === "message")).toHaveLength(2)
    const shadowed = lines(Effect.logInfo("MCP server log", { server: "s", level: "error" }))[0]
    expect(columns(shadowed ?? "").filter((name) => name === "level")).toHaveLength(2)
    expect(shadowed).toContain("level=INFO")
    expect(shadowed).toContain("level=error")
  })

  test("a truncation keeps every budget dimension as a numeric field", () => {
    const [line] = lines(
      Log.event("git.tree.diff.truncated", { "git.files": 750, "git.computed": 300, "git.bytes": 4_194_304 }),
    )
    expect(line).toContain("level=WARN")
    expect(line).toContain("event=git.tree.diff.truncated")
    expect(line).toContain("git.files=750")
    expect(line).toContain("git.computed=300")
    expect(line).toContain("git.bytes=4194304")
  })

  test("phases with the same English remain distinguishable by key", () => {
    const load = lines(
      Log.event("worktree.bootstrap.load.failed", { "worktree.directory": "/w", "worktree.cause": "load failed" }),
    )[0]
    const run = lines(
      Log.event("worktree.bootstrap.run.failed", { "worktree.directory": "/w", "worktree.cause": "run failed" }),
    )[0]
    expect(load).toContain('message="worktree bootstrap failed"')
    expect(run).toContain('message="worktree bootstrap failed"')
    expect(load).toContain("event=worktree.bootstrap.load.failed")
    expect(run).toContain("event=worktree.bootstrap.run.failed")
    expect(mayEgress("worktree.bootstrap.run.failed")).toBe(false)
  })

  test("runner retries separate the provider fault from the stable event identity", () => {
    const [line] = lines(
      Log.event("session.provider.attempt.retry", {
        "session.id": "ses_1",
        attempt: 2,
        "session.attempts.max": 3,
        "session.provider.reason": "Transport",
        "session.provider.message": "connection refused at a private endpoint",
      }),
    )
    expect(line).toContain("event=session.provider.attempt.retry")
    expect(line).toContain('message="provider attempt failed — retrying"')
    expect(line).toContain("session.provider.reason=Transport")
    expect(line).toContain('session.provider.message="connection refused at a private endpoint"')
    expect(mayEgress("session.provider.attempt.retry")).toBe(false)
  })

  test("session revert failures retain their public reference without a reserved cause column", () => {
    const [line] = lines(
      Log.event("session.revert.stage.failed", {
        "session.id": "ses_1",
        "session.ref": "err_1234",
        "snapshot.operation": "preview",
        "snapshot.error": "private snapshot path failed",
      }),
    )
    expect(line).toContain("event=session.revert.stage.failed")
    expect(line).toContain('message="failed to stage session revert"')
    expect(line).toContain("session.ref=err_1234")
    expect(line).toContain("snapshot.operation=preview")
    expect(line).toContain('snapshot.error="private snapshot path failed"')
    expect(columns(line ?? "").filter((name) => name === "cause")).toEqual([])
    expect(mayEgress("session.revert.stage.failed")).toBe(false)
  })

  test("workspace transport and HTTP rejection share their English without sharing an identity", () => {
    const [transport] = lines(
      Log.event("workspace.target.request.failed", {
        "workspace.id": "wrk_1",
        "workspace.cause": "connection refused at a private endpoint",
      }),
    )
    const [rejected] = lines(
      Log.event("workspace.target.response.rejected", {
        "workspace.id": "wrk_1",
        "workspace.http.status": 403,
        "workspace.body": "private response body",
      }),
    )
    expect(transport).toContain("event=workspace.target.request.failed")
    expect(rejected).toContain("event=workspace.target.response.rejected")
    expect(transport).toContain('message="workspace target request failed"')
    expect(rejected).toContain('message="workspace target request failed"')
    expect(rejected).toContain("workspace.http.status=403")
    expect(mayEgress("workspace.target.request.failed")).toBe(false)
    expect(mayEgress("workspace.target.response.rejected")).toBe(false)
  })

  test("workspace replay bounds are typed while the source directory stays local", () => {
    const [line] = lines(
      Log.event("workspace.sync.replay.start", {
        "session.id": "ses_1",
        "workspace.events": 4,
        "workspace.sequence.first": 2,
        "workspace.sequence.last": 5,
        "workspace.directory": "/private/project",
      }),
    )
    expect(line).toContain("event=workspace.sync.replay.start")
    expect(line).toContain('message="sync replay requested"')
    expect(line).toContain("workspace.events=4")
    expect(line).toContain("workspace.sequence.first=2")
    expect(line).toContain("workspace.sequence.last=5")
    expect(mayEgress("workspace.sync.replay.start")).toBe(false)
  })

  test("config-write partial outcomes preserve arrays without exposing their content", () => {
    const [reload] = lines(
      Log.event("config.runtime.reload.failed", {
        "config.domains": ["agents", "catalog"],
        "config.causes": ["private materialisation fault"],
      }),
    )
    const [restart] = lines(
      Log.event("config.runtime.restart.required", {
        "config.keys": ["some_future_key"],
        "config.reasons": ["module cache cannot reload a private package"],
      }),
    )
    expect(reload).toContain("event=config.runtime.reload.failed")
    expect(reload).toContain('message="a config write committed but the runtime could not re-materialise"')
    expect(reload).toContain("config.domains=")
    expect(reload).toContain("config.causes=")
    expect(restart).toContain("event=config.runtime.restart.required")
    expect(mayEgress("config.runtime.reload.failed")).toBe(false)
    expect(mayEgress("config.runtime.restart.required")).toBe(false)
    expect(mayEgress("config.offline.change")).toBe(false)
  })

  test("watcher fallback records both attempted and still-active ignore lists", () => {
    const [line] = lines(
      Log.event("filesystem.watcher.resubscribe.stale", {
        directory: "/private/project",
        "filesystem.ignore.attempted": ["new/**"],
        "filesystem.watched": true,
        "filesystem.ignore.active": ["old/**"],
      }),
    )
    expect(line).toContain("event=filesystem.watcher.resubscribe.stale")
    expect(line).toContain("filesystem.ignore.attempted=")
    expect(line).toContain("filesystem.ignore.active=")
    expect(mayEgress("filesystem.watcher.resubscribe.stale")).toBe(false)
  })

  test("filesystem-search initialization failures name the directory but stay local", () => {
    const [line] = lines(
      Log.event("filesystem.search.init.failed", {
        "filesystem.directory": "/private/project",
        "filesystem.error": "native index unavailable",
      }),
    )
    expect(line).toContain("event=filesystem.search.init.failed")
    expect(line).toContain('message="failed to initialize fff"')
    expect(line).toContain("filesystem.directory=/private/project")
    expect(line).toContain('filesystem.error="native index unavailable"')
    expect(mayEgress("filesystem.search.init.failed")).toBe(false)
  })

  test("offline-policy events preserve host context without putting it on the maintenance plane", () => {
    const [active] = lines(
      Log.event("offline.policy.activate", {
        "offline.policy.hosts": ["private-model.example"],
      }),
    )
    const [blocked] = lines(
      Log.event("offline.request.blocked", {
        "offline.request.url": "https://private.example/prompt",
        "offline.request.host": "private.example",
      }),
    )
    expect(active).toContain("event=offline.policy.activate")
    expect(active).toContain('message="offline mode ACTIVE — HTTP restricted to loopback + provider hosts"')
    expect(active).toContain("offline.policy.hosts=")
    expect(blocked).toContain("event=offline.request.blocked")
    expect(blocked).toContain('message="offline mode blocked outbound request"')
    expect(blocked).toContain("offline.request.url=https://private.example/prompt")
    expect(blocked).toContain("offline.request.host=private.example")
    expect(mayEgress("offline.policy.activate")).toBe(false)
    expect(mayEgress("offline.request.blocked")).toBe(false)
  })

  test("PTY lifecycle fields stay structured and command content stays local", () => {
    const [created] = lines(
      Log.event("pty.session.create", {
        "pty.id": "pty_1",
        "pty.command": "/private/bin/my shell",
        "pty.arguments": ["--login", "project name"],
        "pty.directory": "/private/project",
      }),
    )
    const [exited] = lines(Log.event("pty.session.exit", { "pty.id": "pty_1", "pty.exit_code": 3 }))
    expect(created).toContain("event=pty.session.create")
    expect(created).toContain('message="creating session"')
    expect(created).toContain('pty.command="/private/bin/my shell"')
    expect(created).toContain('pty.arguments="[\\"--login\\",\\"project name\\"]"')
    expect(created).toContain("pty.directory=/private/project")
    expect(exited).toContain("pty.exit_code=3")
    expect(mayEgress("pty.session.create")).toBe(false)
    expect(mayEgress("pty.session.exit")).toBe(false)
  })

  test("a `list` attribute is passed as an ARRAY and lands as the same bytes as before", () => {
    const [line] = lines(Log.event("offline.policy.activate", { "offline.policy.hosts": ["a.example", "b.example"] }))
    expect(line).toContain('offline.policy.hosts="[\\"a.example\\",\\"b.example\\"]"')
    expect(encodeList(["a.example", "b.example"])).toBe('["a.example","b.example"]')
    expect(encodeList([])).toBe("[]")
  })

  test("the list encoding is BOUNDED, which is the property no call site was providing", () => {
    const many = Array.from({ length: LIST_MAX_ITEMS + 5 }, (_, index) => `item-${index}`)
    const encoded = JSON.parse(encodeList(many)) as string[]
    expect(encoded).toHaveLength(LIST_MAX_ITEMS + 1)
    expect(encoded.at(-1)).toBe("…+5 more")
    expect(encoded[0]).toBe("item-0")
    const long = JSON.parse(encodeList(["x".repeat(5_000)])) as string[]
    expect(long[0]!.length).toBeLessThan(250)
    expect(long[0]!.endsWith("…")).toBe(true)
    expect(JSON.parse(encodeList(["a", "b"]))).toEqual(["a", "b"])
  })

  test("an UN-keyed record is untouched — the 36 remaining call sites are not affected", () => {
    const [line] = lines(Effect.logInfo("watcher backend", { directory: "/tmp/x", backend: "windows" }))
    expect(columns(line ?? "")).toEqual(["timestamp", "level", "run", "message", "directory", "backend"])
    expect(line).not.toContain("event=")
  })

  test("a debug-level record is suppressed at INFO, as it is in production", () => {
    expect(lines(Effect.logDebug("quiet"), "Info")).toEqual([])
    expect(lines(Effect.logDebug("loud"), "Debug")).toHaveLength(1)
  })
})
