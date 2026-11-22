
export const SUBSYSTEMS = {
  agent: "Agents and the roster",
  client: "Client-relayed logs",
  community: "Peer-to-peer community",
  config: "Configuration",
  credential: "Credentials",
  filesystem: "Files and watchers",
  format: "Code formatters",
  git: "Version control",
  instance: "Instance lifecycle",
  location: "Workspace locations",
  llm: "Model protocols",
  log: "The log tier itself",
  messenger: "Messenger",
  mcp: "MCP servers",
  offline: "Offline mode",
  plugin: "Plugins",
  pty: "Terminal sessions",
  resource: "Host resources",
  server: "HTTP server",
  session: "Sessions and agent turns",
  snapshot: "Snapshots",
  storage: "Storage migrations",
  tool: "Tools",
  worktree: "Worktrees",
  workspace: "Remote workspaces",
} as const

export type Subsystem = keyof typeof SUBSYSTEMS

export type Level = "debug" | "info" | "warn" | "error"

export type ContentClass = "none" | "correlated" | "user"

export const CONTENT_ORDER: Readonly<Record<ContentClass, number>> = { none: 0, correlated: 1, user: 2 }

export const ATTRIBUTE_CLASSES = {
  id: { content: "none", value: "string" },
  count: { content: "none", value: "number" },
  flag: { content: "none", value: "boolean" },
  correlate: { content: "correlated", value: "string" },
  path: { content: "user", value: "string" },
  text: { content: "user", value: "string" },
  fault: { content: "user", value: "string" },
  list: { content: "user", value: "string[]" },
} as const satisfies Record<string, { readonly content: ContentClass; readonly value: string }>

export type AttributeClass = keyof typeof ATTRIBUTE_CLASSES

export const egressSafe = (cls: AttributeClass): boolean => ATTRIBUTE_CLASSES[cls].content === "none"

export type AttributeValue = {
  readonly id: string
  readonly count: number
  readonly flag: boolean
  readonly correlate: string
  readonly path: string
  readonly text: string
  readonly fault: string
  readonly list: ReadonlyArray<string>
}

export type EventDeclaration = {
  readonly level: Level
  readonly message: string
  readonly attributes: Readonly<Record<string, AttributeClass>>
  readonly content: ContentClass
  readonly file: string
}

export const RESERVED_ATTRIBUTES: ReadonlyArray<string> = ["timestamp", "level", "run", "event", "message", "cause"]


export const CORRELATION_ATTRIBUTES = {
  "session.id": "correlate",
  "session.message": "correlate",
  "session.compaction.id": "correlate",
  "session.hash.expected": "correlate",
  "session.hash.actual": "correlate",
  "workspace.id": "correlate",
  "pty.id": "correlate",
  "agent.id": "correlate",
  "provider.id": "correlate",
  "model.id": "correlate",
  "plugin.id": "correlate",
  "nudge.id": "correlate",

  ref: "id",
  "session.ref": "id",
  "instance.event.id": "id",
  "plugin.event.id": "id",

  step: "count",
} as const satisfies Record<string, AttributeClass>

export const CORRELATOR_SEGMENTS: ReadonlyArray<string> = [
  "id",
  "ref",
  "request",
  "session",
  "hash",
  "trace",
  "span",
  "correlation",
  "turn",
  "project",
]

export const isCorrelatorShaped = (name: string): boolean => {
  const segments = name.split(".")
  return CORRELATOR_SEGMENTS.includes(segments[segments.length - 1] ?? "") || segments.includes("hash")
}

export function correlationFault(name: string, cls: AttributeClass): string | undefined {
  const declared = (CORRELATION_ATTRIBUTES as Readonly<Record<string, AttributeClass>>)[name]
  if (declared !== undefined)
    return declared === cls
      ? undefined
      : `"${name}" is class "${cls}" here but CORRELATION_ATTRIBUTES says "${declared}". A correlation id has ONE class, decided there.`
  if (isCorrelatorShaped(name))
    return `"${name}" reads as a correlation id but is not in CORRELATION_ATTRIBUTES. Add it with its class and the reason it may or may not egress — never leave it to default.`
  return undefined
}


export const LIST_MAX_ITEMS = 20
export const LIST_MAX_ITEM_CHARS = 200

export const encodeList = (values: ReadonlyArray<string>): string => {
  const shown = values
    .slice(0, LIST_MAX_ITEMS)
    .map((value) => (value.length > LIST_MAX_ITEM_CHARS ? value.slice(0, LIST_MAX_ITEM_CHARS) + "…" : value))
  const rest = values.length - shown.length
  return JSON.stringify(rest > 0 ? [...shown, `…+${rest} more`] : shown)
}


export function messageFault(message: string): string | undefined {
  const shape = /\$\{|%[sdifjo]\b|\{\}|\{[0-9]\}/.exec(message)
  return shape === null
    ? undefined
    : `message contains the interpolation marker ${JSON.stringify(shape[0])}. A declared message is a CONSTANT — the value belongs in an attribute, which is the only form a query or a redaction pass can see.`
}

export const EVENTS = {
  "config.content.load": {
    level: "debug",
    message: "loaded custom config from NOVACLAW_CONFIG_CONTENT",
    attributes: {},
    content: "none",
    file: "packages/novaclaw/src/config/config.ts",
  },
  "config.directory.load": {
    level: "debug",
    message: "loading config from NOVACLAW_CONFIG_DIR",
    attributes: { "config.directory": "path" },
    content: "user",
    file: "packages/novaclaw/src/config/config.ts",
  },
  "config.dependency.install.failed": {
    level: "warn",
    message: "background dependency install failed",
    attributes: { "config.directory": "path", "config.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/config/config.ts",
  },
  "config.file.load": {
    level: "info",
    message: "loading",
    attributes: { path: "path" },
    content: "user",
    file: "packages/novaclaw/src/config/config.ts",
  },
  "config.credential.relocated": {
    level: "warn",
    message: "moved an inline API key to the endpoint credential row",
    attributes: { "config.endpoints": "list" },
    content: "user",
    file: "packages/core/src/config-store-write.ts",
  },
  "config.global.load.failed": {
    level: "error",
    message: "failed to load global config, using defaults",
    attributes: { "config.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/config/config.ts",
  },
  "config.store.key.retired": {
    level: "warn",
    message: "retired a stored config key the schema no longer declares",
    attributes: { "config.keys": "list" },
    content: "user",
    file: "packages/novaclaw/src/config/config.ts",
  },
  "config.offline.change": {
    level: "info",
    message: "offline policy changed by a config write",
    attributes: { "config.offline.enabled": "flag", "config.offline.hosts": "list" },
    content: "user",
    file: "packages/core/src/config-store-write.ts",
  },
  "config.patch.key.unknown": {
    level: "warn",
    message: "config PATCH refused, unknown top-level key",
    attributes: { "config.keys": "list", "config.hidden": "count" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/groups/config.ts",
  },
  "filesystem.watcher.overflow": {
    level: "warn",
    message: "file watcher overflowed — events were dropped",
    attributes: { directory: "path" },
    content: "user",
    file: "packages/core/src/filesystem/watcher.ts",
  },
  "config.patch.value.null": {
    level: "warn",
    message: "config PATCH refused, null is not a deletion",
    attributes: { "config.keys": "list", "config.hidden": "count" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/groups/config.ts",
  },

  "config.reference.materialize.failed": {
    level: "warn",
    message: "failed to materialize reference",
    attributes: { "config.reference": "text", "config.repository": "text", "config.cause": "fault" },
    content: "user",
    file: "packages/core/src/reference.ts",
  },
  "config.remove.applied": {
    level: "info",
    message: "config paths were removed",
    attributes: { "config.paths": "list", "config.cleared": "list" },
    content: "user",
    file: "packages/core/src/config-store-write.ts",
  },
  "llm.reasoning.effort.learned": {
    level: "info",
    message:
      "a model refused a reasoning effort and named the ones it takes; requests to it now ask for the nearest accepted one",
    attributes: { "provider.model": "text", "reasoning.efforts": "text" },
    content: "user",
    file: "packages/core/src/session/runner/model.ts",
  },
  "llm.parameter.refused": {
    level: "info",
    message: "a model refused a request parameter by name; requests to it now omit it",
    attributes: { "provider.model": "text", "sampling.parameters": "text" },
    content: "user",
    file: "packages/core/src/session/runner/model.ts",
  },
  "config.runtime.propagate.failed": {
    level: "error",
    message: "a committed config change could not be signalled to another process, which keeps its old view",
    attributes: { "config.domains": "list", "config.causes": "list" },
    content: "user",
    file: "packages/core/src/config-store-write.ts",
  },
  "config.runtime.reload.failed": {
    level: "error",
    message: "a config write committed but the runtime could not re-materialise",
    attributes: { "config.domains": "list", "config.causes": "list" },
    content: "user",
    file: "packages/core/src/config-store-write.ts",
  },
  "config.runtime.restart.required": {
    level: "warn",
    message: "a config write is stored but NOT LIVE until this instance restarts",
    attributes: { "config.keys": "list", "config.reasons": "list" },
    content: "user",
    file: "packages/core/src/config-store-write.ts",
  },
  "config.settings.migrated": {
    level: "warn",
    message: "a stored setting was repaired by a migration",
    attributes: { "config.notice": "text" },
    content: "user",
    file: "packages/core/src/settings-config-migrate.ts",
  },
  "config.settings.seed.skipped": {
    level: "warn",
    message: "settings seed skipped invalid keys",
    attributes: { "config.notice": "text" },
    content: "user",
    file: "packages/core/src/settings-config-seed.ts",
  },
  "config.catalog.seed.dropped": {
    level: "warn",
    message: "a config document was dropped and none of it was seeded",
    attributes: { "config.path": "text", "config.notice": "text" },
    content: "user",
    file: "packages/core/src/catalog-seed.ts",
  },
  "config.seed.ignored": {
    level: "info",
    message: "a config file is present but did not apply — these stores already have rows",
    attributes: { "config.path": "text", "config.stores": "list" },
    content: "user",
    file: "packages/core/src/config-seed-startup.ts",
  },
  "config.settings.skipped": {
    level: "warn",
    message: "settings keys were skipped",
    attributes: { "config.notice": "text" },
    content: "user",
    file: "packages/core/src/config.ts",
  },
  "config.store.read.degraded": {
    level: "warn",
    message:
      "stored config rows failed validation and are unavailable; every other row still loaded. Fix or delete the named rows in the Registry app.",
    attributes: {
      "config.kind": "id",
      "config.table": "id",
      "config.invalid": "count",
      "config.rows": "text",
    },
    content: "user",
    file: "packages/core/src/config-store-factory.ts",
  },
  "config.username.read.failed": {
    level: "warn",
    message: "failed to read system username, using fallback",
    attributes: { "config.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/config/config.ts",
  },

  "credential.setting.unreadable": {
    level: "error",
    message: "a stored credential is invalid and was not loaded",
    attributes: { "credential.path": "text", "credential.cause": "fault" },
    content: "user",
    file: "packages/core/src/credential.ts",
  },

  "filesystem.search.init.failed": {
    level: "warn",
    message: "failed to initialize fff",
    attributes: { "filesystem.directory": "path", "filesystem.error": "fault" },
    content: "user",
    file: "packages/core/src/filesystem/search.ts",
  },
  "filesystem.watcher.init.failed": {
    level: "error",
    message: "failed to init watcher service",
    attributes: { "filesystem.cause": "fault" },
    content: "user",
    file: "packages/core/src/filesystem/watcher.ts",
  },
  "filesystem.watcher.release.failed": {
    level: "error",
    message: "watcher: failed to release a subscription",
    attributes: { directory: "path", "filesystem.cause": "fault" },
    content: "user",
    file: "packages/core/src/filesystem/watcher.ts",
  },
  "filesystem.watcher.resubscribe.failed": {
    level: "error",
    message: "watcher: re-subscribe failed",
    attributes: { directory: "path", "filesystem.cause": "fault" },
    content: "user",
    file: "packages/core/src/filesystem/watcher.ts",
  },
  "filesystem.watcher.resubscribe.stale": {
    level: "error",
    message: "watcher: re-subscribe failed — the PREVIOUS ignore list is still in force",
    attributes: {
      directory: "path",
      "filesystem.ignore.attempted": "list",
      "filesystem.watched": "flag",
      "filesystem.ignore.active": "list",
    },
    content: "user",
    file: "packages/core/src/filesystem/watcher.ts",
  },
  "filesystem.watcher.start": {
    level: "info",
    message: "watcher backend",
    attributes: { directory: "path", platform: "id", backend: "id" },
    content: "user",
    file: "packages/core/src/filesystem/watcher.ts",
  },
  "filesystem.watcher.start.unsupported": {
    level: "error",
    message: "watcher backend not supported",
    attributes: { directory: "path", platform: "id" },
    content: "user",
    file: "packages/core/src/filesystem/watcher.ts",
  },
  "filesystem.watcher.start.unavailable": {
    level: "error",
    message: "watcher host library unavailable",
    attributes: { directory: "path", platform: "id" },
    content: "user",
    file: "packages/core/src/filesystem/watcher.ts",
  },
  "filesystem.watcher.subscribe.failed": {
    level: "error",
    message: "failed to subscribe",
    attributes: { directory: "path", "filesystem.cause": "fault" },
    content: "user",
    file: "packages/core/src/filesystem/watcher.ts",
  },

  "format.command.run": {
    level: "info",
    message: "running",
    attributes: { "format.file": "path", "format.command": "list" },
    content: "user",
    file: "packages/novaclaw/src/format/index.ts",
  },
  "format.file.format.failed": {
    level: "error",
    message: "failed",
    attributes: { "format.file": "path", "format.command": "list", "format.environment": "list" },
    content: "user",
    file: "packages/novaclaw/src/format/index.ts",
  },
  "format.file.spawn.failed": {
    level: "error",
    message: "failed to format file",
    attributes: {
      "format.file": "path",
      "format.command": "list",
      "format.environment": "list",
      "format.cause": "fault",
    },
    content: "user",
    file: "packages/novaclaw/src/format/index.ts",
  },
  "format.file.start": {
    level: "info",
    message: "formatting",
    attributes: { "format.file": "path" },
    content: "user",
    file: "packages/novaclaw/src/format/index.ts",
  },
  "format.registry.init": {
    level: "info",
    message: "init",
    attributes: {},
    content: "none",
    file: "packages/novaclaw/src/format/index.ts",
  },
  "format.registry.init.disabled": {
    level: "info",
    message: "all formatters are disabled",
    attributes: {},
    content: "none",
    file: "packages/novaclaw/src/format/index.ts",
  },

  "git.tree.diff.truncated": {
    level: "warn",
    message: "Git.tree.diff:",
    attributes: { "git.files": "count", "git.computed": "count", "git.bytes": "count" },
    content: "none",
    file: "packages/core/src/git.ts",
  },

  "instance.bootstrap.start": {
    level: "info",
    message: "bootstrapping",
    attributes: { directory: "path" },
    content: "user",
    file: "packages/novaclaw/src/project/bootstrap.ts",
  },
  "instance.bootstrap.service.failed": {
    level: "warn",
    message: "init failed",
    attributes: { "instance.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/project/bootstrap.ts",
  },
  "instance.capability.start.failed": {
    level: "error",
    message: "optional capability could not start",
    attributes: { "instance.capability": "id", "instance.cause": "fault" },
    content: "user",
    file: "packages/core/src/effect/capability.ts",
  },
  "instance.capability.health.failed": {
    level: "error",
    message: "capability service health check failed",
    attributes: { "instance.capability": "id", "instance.cause": "fault" },
    content: "user",
    file: "packages/core/src/capability-service-runtime.ts",
  },
  "instance.capability.pump.failed": {
    level: "error",
    message: "capability service queue pump failed",
    attributes: { "instance.cause": "fault" },
    content: "user",
    file: "packages/core/src/capability-service-runtime.ts",
  },
  "instance.database.refused": {
    level: "error",
    message: "the instance database could not be used; NovaClaw stopped rather than write into it",
    attributes: {
      "instance.database": "path",
      "instance.database.kind": "id",
      "instance.database.migration": "id",
      "instance.cause": "text",
    },
    content: "user",
    file: "packages/core/src/database/database.ts",
  },
  "instance.database.history.failed": {
    level: "warn",
    message: "database history maintenance failed",
    attributes: { "instance.database.phase": "id", "instance.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/storage/database-history.ts",
  },
  "instance.dispose.failed": {
    level: "warn",
    message: "instance disposal failed",
    attributes: { "instance.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/lifecycle.ts",
  },
  "instance.flags.parse.failed": {
    level: "warn",
    message: "runtime flags could not be parsed; the affected flags fell back to their defaults",
    attributes: { "instance.flags": "id", "instance.cause": "text" },
    content: "user",
    file: "packages/novaclaw/src/effect/runtime-flags.ts",
  },
  "instance.global.dispose.failed": {
    level: "warn",
    message: "global disposal failed",
    attributes: { "instance.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/server/global-lifecycle.ts",
  },
  "instance.listener.notify.failed": {
    level: "error",
    message: "event listener failed",
    attributes: { "instance.event.id": "id", "instance.event.type": "id", "instance.cause": "fault" },
    content: "user",
    file: "packages/core/src/event.ts",
  },
  "instance.schedule.tick.failed": {
    level: "error",
    message: "agent schedule tick failed",
    attributes: { "instance.cause": "fault" },
    content: "user",
    file: "packages/core/src/schedule/scheduler.ts",
  },
  "session.compaction.folded.saved": {
    level: "info",
    message: "folded conversation saved to the agent's scratch folder",
    attributes: { "session.id": "correlate", "compaction.folded.file": "path", "compaction.folded.chars": "count" },
    content: "user",
    file: "packages/core/src/session/compaction.ts",
  },
  "session.compaction.summary.retry": {
    level: "warn",
    message: "the compaction summary came back empty or failed; nothing was folded and the summary is asked again",
    attributes: {
      "session.id": "correlate",
      "compaction.summary.failure": "text",
      "compaction.summary.attempt": "count",
      "compaction.summary.retry.ms": "count",
    },
    content: "user",
    file: "packages/core/src/session/compaction.ts",
  },
  "session.compaction.folded.unsaved": {
    level: "warn",
    message: "could not save the folded conversation, so no tombstone was written",
    attributes: { "session.id": "correlate", "compaction.folded.chars": "count", "compaction.folded.error": "fault" },
    content: "user",
    file: "packages/core/src/session/compaction.ts",
  },
  "session.compaction.memos.failed": {
    level: "warn",
    message: "could not materialize the memo shadow after compaction",
    attributes: { "session.id": "correlate", error: "fault" },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.compaction.coordination.failed": {
    level: "warn",
    message: "could not materialize the coordination board after compaction",
    attributes: { "session.id": "correlate", error: "fault" },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "agent.retire.cleaner.failed": {
    level: "warn",
    message: "a retired agent's cleanup step failed",
    attributes: { "agent.id": "correlate", "agent.cleaner": "id", "agent.fault": "fault" },
    content: "user",
    file: "packages/core/src/agent/retire.ts",
  },
  "agent.retire.cleaner.missing": {
    level: "warn",
    message: "a declared cleanup step was never wired, so it did not run",
    attributes: { "agent.id": "correlate", "agent.cleaner": "id" },
    content: "correlated",
    file: "packages/core/src/agent/retire.ts",
  },
  "instance.agents.nameless": {
    level: "info",
    message: "officers that still had name-shaped ids were given nameless ids, once, across the database and their files",
    attributes: {
      "instance.agents.renamed": "list",
      "instance.agents.rows": "count",
      "instance.agents.files": "count",
      "instance.agents.held": "list",
    },
    content: "user",
    file: "packages/core/src/agent/nameless-ids.ts",
  },
  "agent.scratch.renamed": {
    level: "info",
    message: "an officer's scratch folder was renamed after the officer; the old path is kept as an alias",
    attributes: { "agent.id": "correlate", "agent.scratch.from": "path", "agent.scratch.to": "path" },
    content: "user",
    file: "packages/core/src/config/plugin/agent.ts",
  },
  "agent.scratch.rename.held": {
    level: "warn",
    message: "an officer's scratch folder could not be renamed yet (in use); it keeps its old name and is retried",
    attributes: {
      "agent.id": "correlate",
      "agent.scratch.from": "path",
      "agent.scratch.to": "path",
      "agent.fault": "fault",
    },
    content: "user",
    file: "packages/core/src/config/plugin/agent.ts",
  },
  "agent.reassign.successor.failed": {
    level: "warn",
    message: "could not open a reassigned colleague's new chat; the archive was rolled back",
    attributes: { "agent.id": "correlate", "session.id": "correlate", "agent.fault": "fault" },
    content: "user",
    file: "packages/core/src/agent/reassignment.ts",
  },
  "agent.reassign.notice.failed": {
    level: "warn",
    message: "could not deliver the notice explaining a colleague's reassignment",
    attributes: { "agent.id": "correlate", "session.id": "correlate", "agent.fault": "fault" },
    content: "user",
    file: "packages/core/src/agent/reassignment.ts",
  },
  "session.model.requeued": {
    level: "info",
    message: "an officer queued for a substitute seat went back to its assigned model, which recovered first",
    attributes: {
      "session.id": "correlate",
      "model.requested": "id",
      "device.key": "id",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.model.default.used": {
    level: "warn",
    message: "an officer's work resolved to the instance default — no session model was named",
    attributes: {
      "session.id": "correlate",
      "session.agent": "id",
      "model.used": "id",
      "model.reason": "id",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/model.ts",
  },
  "session.model.fallback": {
    level: "warn",
    message: "configured model could not serve — ran on the default",
    attributes: {
      "session.id": "correlate",
      "model.requested": "id",
      "model.used": "id",
      "model.reason": "id",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/model.ts",
  },
  "session.model.retired": {
    level: "warn",
    message: "model is not served by its endpoint — cleared the session's pin",
    attributes: {
      "session.id": "correlate",
      "model.retired": "id",
      "model.used": "id",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "config.ghosts.pruned": {
    level: "warn",
    message: "pruned references to models the catalog no longer serves",
    attributes: {
      "catalog.ghosts": "list",
      "catalog.officers-repinned": "list",
      "catalog.default-cleared": "flag",
    },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/server.ts",
  },
  "instance.store.create": {    level: "info",
    message: "creating instance",
    attributes: { directory: "path" },
    content: "user",
    file: "packages/novaclaw/src/project/instance-store.ts",
  },
  "resource.fleet.exceeded": {
    level: "warn",
    message: "session worker fleet is over its memory ceiling",
    attributes: {
      "resource.breach": "id",
      "resource.count": "count",
      "resource.bytes": "count",
      "resource.limit": "count",
    },
    content: "none",
    file: "packages/novaclaw/src/storage/worker-watch.ts",
  },
  "resource.fleet.measure": {
    level: "debug",
    message: "session worker fleet memory",
    attributes: { "resource.count": "count", "resource.bytes": "count", "resource.metric": "id" },
    content: "none",
    file: "packages/novaclaw/src/storage/worker-watch.ts",
  },
  "session.steering.injected": {
    level: "debug",
    message: "harness interjection admitted",
    attributes: { "session.id": "correlate", "steering.reason": "id" },
    content: "correlated",
    file: "packages/core/src/session/steering.ts",
  },
  "session.steering.refused": {
    level: "warn",
    message: "harness interjection refused: not an agent session",
    attributes: { "session.id": "correlate", "steering.mode": "id", "steering.reason": "id" },
    content: "correlated",
    file: "packages/core/src/session/steering.ts",
  },
  "session.colleague.wake.held": {
    level: "info",
    message: "delivered a colleague's message without starting the stopped session",
    attributes: { "session.id": "correlate", "session.reason": "id" },
    content: "correlated",
    file: "packages/core/src/session/colleague-handoff.ts",
  },
  "instance.store.dispose": {
    level: "info",
    message: "disposing instance",
    attributes: { directory: "path" },
    content: "user",
    file: "packages/novaclaw/src/project/instance-store.ts",
  },
  "server.cors.preflight.allowed": {
    level: "debug",
    message: "cors preflight allowed",
    attributes: {
      "server.route": "text",
      "server.cors.origin": "id",
      "server.cors.method": "id",
      "server.cors.headers": "text",
      "server.cors.status": "count",
    },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/middleware/cors-outcome-log.ts",
  },
  "server.cors.preflight.noorigin": {
    level: "warn",
    message: "cors preflight without an origin",
    attributes: { "server.route": "text", "server.cors.method": "id", "server.cors.status": "count" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/middleware/cors-outcome-log.ts",
  },
  "server.cors.preflight.refused": {
    level: "warn",
    message: "cors preflight refused by policy",
    attributes: {
      "server.route": "text",
      "server.cors.origin": "id",
      "server.cors.method": "id",
      "server.cors.headers": "text",
      "server.cors.status": "count",
    },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/middleware/cors-outcome-log.ts",
  },
  "server.cors.preflight.passthrough": {
    level: "warn",
    message: "cors preflight answered without an allow-origin header",
    attributes: {
      "server.route": "text",
      "server.cors.origin": "id",
      "server.cors.method": "id",
      "server.cors.headers": "text",
      "server.cors.status": "count",
    },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/middleware/cors-outcome-log.ts",
  },
  "instance.store.dispose.all": {
    level: "info",
    message: "disposing all instances",
    attributes: {},
    content: "none",
    file: "packages/novaclaw/src/project/instance-store.ts",
  },
  "instance.store.dispose.failed": {
    level: "warn",
    message: "instance dispose failed",
    attributes: { directory: "path", "instance.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/project/instance-store.ts",
  },
  "instance.disposer.run.failed": {
    level: "warn",
    message: "instance disposer did not finish",
    attributes: { directory: "path", "instance.disposers": "list" },
    content: "user",
    file: "packages/novaclaw/src/project/instance-store.ts",
  },
  "instance.store.reload": {
    level: "info",
    message: "reloading instance",
    attributes: { directory: "path" },
    content: "user",
    file: "packages/novaclaw/src/project/instance-store.ts",
  },



  "location.services.boot": {
    level: "info",
    message: "booting location services",
    attributes: { directory: "path", workspaceID: "id" },
    content: "user",
    file: "packages/core/src/location-services.ts",
  },

  "llm.cache.breakpoint.truncated": {
    level: "warn",
    message: "cache breakpoints beyond the protocol limit were dropped",
    attributes: { "llm.protocol": "id", "llm.dropped": "count", "llm.limit": "count" },
    content: "none",
    file: "packages/llm/src/protocols/anthropic-messages.ts",
  },
  "llm.catalog.fetch.failed": {
    level: "error",
    message: "failed to fetch models.dev",
    attributes: { "llm.cause": "fault" },
    content: "user",
    file: "packages/core/src/models-dev.ts",
  },

  "log.file.usage": {
    level: "info",
    message: "log directory usage",
    attributes: {
      "log.bytes": "count",
      "log.active.bytes": "count",
      "log.segments": "count",
    },
    content: "none",
    file: "packages/core/src/observability/logging.ts",
  },
  "log.file.rate": {
    level: "info",
    message: "log write rate",
    attributes: {
      "log.bytes.per.hour": "count",
      "log.active.bytes": "count",
      "log.span.hours": "count",
    },
    content: "none",
    file: "packages/core/src/observability/logging.ts",
  },

  "messenger.account.reconcile.skipped": {
    level: "warn",
    message:
      "messenger: skipping reconcile — the account table could not be read; live connections are left exactly as they are",
    attributes: {},
    content: "none",
    file: "packages/core/src/messenger/gateway.ts",
  },
  "messenger.console.bind.created": {
    level: "info",
    message: "messenger: bound the self-chat to a fresh console session",
    attributes: { "messenger.account_label": "text" },
    content: "user",
    file: "packages/core/src/messenger/gateway.ts",
  },
  "messenger.discord.backfill.truncated": {
    level: "info",
    message: "discord: caught up missed messages; older ones beyond the page were skipped",
    attributes: { "messenger.limit": "count", "messenger.chat": "text" },
    content: "user",
    file: "packages/core/src/messenger/driver/discord.ts",
  },
  "messenger.reddit.listing.gap": {
    level: "warn",
    message: "reddit: more new items than the listing can serve — the oldest of this window were not delivered",
    attributes: { "messenger.limit": "count", "messenger.chat": "text" },
    content: "user",
    file: "packages/core/src/messenger/driver/reddit.ts",
  },
  "messenger.driver.whatsapp.enabled": {
    level: "info",
    message: "messenger: WhatsApp (Baileys) driver enabled",
    attributes: {},
    content: "none",
    file: "packages/novaclaw/src/messenger/external-driver-source.ts",
  },
  "messenger.gateway.start": {
    level: "info",
    message: "messenger gateway starting",
    attributes: {},
    content: "none",
    file: "packages/core/src/messenger/gateway.ts",
  },
  "messenger.event.subscription.restarted": {
    level: "error",
    message: "messenger: an outbound event relay failed and will resubscribe",
    attributes: {
      "messenger.event": "text",
      "messenger.failure": "fault",
    },
    content: "user",
    file: "packages/core/src/messenger/gateway.ts",
  },
  "messenger.command.stranger.ignored": {
    level: "info",
    message: "messenger: a command from a stranger was ignored — answering one is still an outbound",
    attributes: {
      "messenger.account": "id",
      "messenger.chat": "text",
      "messenger.command": "text",
    },
    content: "user",
    file: "packages/core/src/messenger/gateway.ts",
  },
  "messenger.inbound.route.rejected": {
    level: "warn",
    message:
      "messenger: cannot route inbound — the messenger database could not be read; the message was not delivered",
    attributes: { "messenger.route": "text" },
    content: "user",
    file: "packages/core/src/messenger/gateway.ts",
  },
  "messenger.operator.notice.failed": {
    level: "warn",
    message: "messenger: could not deliver an operator notice",
    attributes: {
      "messenger.chat": "text",
      "messenger.account": "id",
      "messenger.failure": "text",
    },
    content: "user",
    file: "packages/core/src/messenger/gateway.ts",
  },
  "messenger.operator.notice.unbound": {
    level: "info",
    message: "messenger: no connected operator chat to notify — the Settings banner carries the notice alone",
    attributes: {},
    content: "none",
    file: "packages/core/src/messenger/gateway.ts",
  },
  "messenger.store.read.failed": {
    level: "warn",
    message: "MessengerStore: the messenger database could not be read",
    attributes: { "messenger.operation": "text", "messenger.cause": "fault" },
    content: "user",
    file: "packages/core/src/messenger/store.ts",
  },

  "mcp.auth.registration.required": {
    level: "warn",
    message: "MCP server requires a pre-registered client ID",
    attributes: { server: "id" },
    content: "none",
    file: "packages/novaclaw/src/mcp/index.ts",
  },
  "mcp.auth.required": {
    level: "warn",
    message: "MCP server requires authentication",
    attributes: { server: "id", "mcp.hint": "text" },
    content: "user",
    file: "packages/novaclaw/src/mcp/index.ts",
  },
  "mcp.catalog.list.failed": {
    level: "warn",
    message: "failed to get MCP catalog entries",
    attributes: { server: "id", "mcp.catalog": "id", "mcp.error": "fault" },
    content: "user",
    file: "packages/novaclaw/src/mcp/catalog.ts",
  },
  "mcp.prompt.resolve.failed": {
    level: "warn",
    message: "MCP prompt resolution failed",
    attributes: { "mcp.prompt": "text", "mcp.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/mcp/external-command-source.ts",
  },
  "mcp.command.prompts.unavailable": {
    level: "debug",
    message: "MCP prompts unavailable for V2 location",
    attributes: { directory: "path", "mcp.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/mcp/external-command-source.ts",
  },
  "mcp.config.entry.invalid": {
    level: "error",
    message: "Ignoring MCP config entry without type",
    attributes: { server: "id" },
    content: "none",
    file: "packages/novaclaw/src/mcp/index.ts",
  },
  "mcp.config.server.connecting": {
    level: "info",
    message: "MCP server added or changed by a config write — connecting",
    attributes: { server: "id" },
    content: "none",
    file: "packages/novaclaw/src/mcp/index.ts",
  },
  "mcp.config.server.disabled": {
    level: "info",
    message: "MCP server disabled by a config write",
    attributes: { server: "id" },
    content: "none",
    file: "packages/novaclaw/src/mcp/index.ts",
  },
  "mcp.config.server.removed": {
    level: "info",
    message: "MCP server removed by a config write",
    attributes: { server: "id" },
    content: "none",
    file: "packages/novaclaw/src/mcp/index.ts",
  },
  "mcp.connection.close": {
    level: "warn",
    message: "MCP connection closed",
    attributes: { server: "id" },
    content: "none",
    file: "packages/novaclaw/src/mcp/index.ts",
  },
  "mcp.request.client.missing": {
    level: "warn",
    message: "MCP client not found for request",
    attributes: { server: "id", "mcp.operation": "id" },
    content: "none",
    file: "packages/novaclaw/src/mcp/index.ts",
  },
  "mcp.request.failed": {
    level: "error",
    message: "MCP request failed",
    attributes: { server: "id", "mcp.operation": "id", "mcp.target": "text", "mcp.error": "fault" },
    content: "user",
    file: "packages/novaclaw/src/mcp/index.ts",
  },
  "mcp.server.unavailable": {
    level: "warn",
    message: "MCP server unavailable",
    attributes: { server: "id", "mcp.transport": "id", "mcp.status": "id" },
    content: "none",
    file: "packages/novaclaw/src/mcp/index.ts",
  },
  "mcp.server.output": {
    level: "info",
    message: "MCP server log",
    attributes: { server: "id", "mcp.logger": "id", "mcp.level": "id", "mcp.data": "text" },
    content: "user",
    file: "packages/novaclaw/src/mcp/index.ts",
  },
  "mcp.tool.cache.missing": {
    level: "warn",
    message: "missing cached tools for connected server",
    attributes: { server: "id" },
    content: "none",
    file: "packages/novaclaw/src/mcp/index.ts",
  },
  "mcp.tool.source.unavailable": {
    level: "debug",
    message: "MCP tools unavailable for V2 location",
    attributes: { directory: "path", "mcp.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/mcp/external-tool-source.ts",
  },

  "offline.policy.activate": {
    level: "info",
    message: "offline mode ACTIVE — HTTP restricted to loopback + provider hosts",
    attributes: { "offline.policy.hosts": "list" },
    content: "user",
    file: "packages/core/src/offline.ts",
  },
  "offline.request.blocked": {
    level: "warn",
    message: "offline mode blocked outbound request",
    attributes: { "offline.request.url": "text", "offline.request.host": "text" },
    content: "user",
    file: "packages/core/src/offline.ts",
  },

  "plugin.config.dropped": {
    level: "warn",
    message:
      "a config-declared external plugin was REMOVED and will not load — external plugins now come only " +
      "from a file you drop under plugin/ in a NovaClaw config directory, or out-of-process via MCP",
    attributes: { "plugin.package": "text" },
    content: "user",
    file: "packages/core/src/database/migration/20260819032112_drop_plugin_config.ts",
  },
  "plugin.event.delivery.failed": {
    level: "error",
    message: "Plugin event handler failed",
    attributes: { "plugin.event.type": "id", "plugin.event.id": "id", "plugin.cause": "fault" },
    content: "user",
    file: "packages/core/src/plugin/host.ts",
  },
  "plugin.event.dropped": {
    level: "warn",
    message: "Plugin event dropped — subscriber buffer full",
    attributes: { "plugin.event.type": "id", "plugin.event.id": "id", "plugin.event.capacity": "count" },
    content: "none",
    file: "packages/core/src/plugin/host.ts",
  },
  "plugin.event.subscription.stopped": {
    level: "error",
    message: "Plugin event subscription stopped",
    attributes: { "plugin.event.type": "id", "plugin.cause": "fault" },
    content: "user",
    file: "packages/core/src/plugin/host.ts",
  },
  "plugin.event.subscription.unsupported": {
    level: "warn",
    message: "Plugin subscribed to an event type the kernel never publishes",
    attributes: { "plugin.event.type": "id" },
    content: "none",
    file: "packages/core/src/plugin/host.ts",
  },
  "plugin.external.load.failed": {
    level: "warn",
    message: "external plugin failed to load and is UNAVAILABLE — every other plugin still loaded",
    attributes: { "plugin.package": "text", "plugin.cause": "fault" },
    content: "user",
    file: "packages/core/src/config/plugin/external.ts",
  },
  "plugin.external.loaded": {
    level: "info",
    message: "external plugin loaded — capabilities are DECLARED by the plugin, not enforced by us",
    attributes: {
      "plugin.package": "text",
      "plugin.id": "correlate",
      "plugin.capabilities": "text",
      "plugin.capabilities.unknown": "text",
    },
    content: "user",
    file: "packages/core/src/config/plugin/external.ts",
  },
  "plugin.external.skipped": {
    level: "debug",
    message: "skipping external plugins",
    attributes: {},
    content: "none",
    file: "packages/core/src/config/plugin/external.ts",
  },

  "pty.client.attach": {
    level: "info",
    message: "client attached to session",
    attributes: { "pty.id": "correlate", "pty.directory": "path" },
    content: "user",
    file: "packages/core/src/pty.ts",
  },
  "pty.session.create": {
    level: "info",
    message: "creating session",
    attributes: { "pty.id": "correlate", "pty.command": "text", "pty.arguments": "list", "pty.directory": "path" },
    content: "user",
    file: "packages/core/src/pty.ts",
  },
  "pty.session.exit": {
    level: "info",
    message: "session exited",
    attributes: { "pty.id": "correlate", "pty.exit_code": "count" },
    content: "correlated",
    file: "packages/core/src/pty.ts",
  },
  "pty.session.remove": {
    level: "info",
    message: "removing session",
    attributes: { "pty.id": "correlate" },
    content: "correlated",
    file: "packages/core/src/pty.ts",
  },

  "resource.headroom.measure.failed": {
    level: "warn",
    message: "Resource headroom measurement failed:",
    attributes: { "resource.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/storage/resource-pressure-context.ts",
  },
  "server.event.dropped": {
    level: "debug",
    message: "event omitted from the public stream",
    attributes: { "instance.event.type": "id" },
    content: "none",
    file: "packages/server/src/handlers/event.ts",
  },
  "server.file.find": {
    level: "info",
    message: "find file",
    attributes: {
      "server.query": "text",
      "server.type": "id",
      "server.directory": "path",
      "server.limit": "count",
      "server.results": "count",
      "server.duration": "count",
    },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/file.ts",
  },
  "server.global.event.connected": {
    level: "info",
    message: "global event stream connected",
    attributes: {},
    content: "none",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/global.ts",
  },
  "server.global.event.overflow": {
    level: "warn",
    message: "an event stream client fell behind and was disconnected to force a resync",
    attributes: { "server.stream": "id", "server.buffered": "count" },
    content: "none",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/global.ts",
  },
  "server.global.event.disconnected": {
    level: "info",
    message: "global event stream disconnected",
    attributes: {},
    content: "none",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/global.ts",
  },
  "server.mdns.publish.skipped": {
    level: "warn",
    message: "mDNS enabled but hostname is loopback, skipping publish",
    attributes: {},
    content: "none",
    file: "packages/novaclaw/src/server/server.ts",
  },
  "server.recipes.seeded": {
    level: "info",
    message: "seeded recipes",
    attributes: { "server.created": "count" },
    content: "none",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/server.ts",
  },

  "server.request.fail": {
    level: "error",
    message: "failed",
    attributes: { ref: "id", "server.error": "fault", "server.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/middleware/error.ts",
  },
  "server.schema.rejection": {
    level: "warn",
    message: "schema rejection",
    attributes: { "server.kind": "id", "server.reason": "text" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/middleware/schema-error.ts",
  },
  "session.adhoc.copy.failed": {
    level: "warn",
    message: "adhoc tool copy-on-spawn failed",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session/spawner.ts",
  },

  "client.log.debug": {
    level: "debug",
    message: "client log",
    attributes: { "client.service": "id", "client.message": "text" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/control.ts",
  },
  "client.log.info": {
    level: "info",
    message: "client log",
    attributes: { "client.service": "id", "client.message": "text" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/control.ts",
  },
  "client.log.warn": {
    level: "warn",
    message: "client log",
    attributes: { "client.service": "id", "client.message": "text" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/control.ts",
  },
  "client.log.error": {
    level: "error",
    message: "client log",
    attributes: { "client.service": "id", "client.message": "text" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/control.ts",
  },

  "session.folder.substituted": {
    level: "warn",
    message: "session working folder is gone; running in a scratch folder",
    attributes: { "session.id": "correlate", "session.folder.missing": "path", "session.folder.scratch": "path" },
    content: "user",
    file: "packages/novaclaw/src/session-worker/execution.ts",
  },

  "session.changes.refresh.failed": {
    level: "warn",
    message: "changes-summary refresh failed",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session/runner/maintenance.ts",
  },
  "session.compaction.manual.failed": {
    level: "error",
    message: "manual compaction failed",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.compaction.manual.settled": {
    level: "info",
    message: "manual compaction settled",
    attributes: { "session.id": "correlate", compacted: "flag" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.compaction.prune.planned": {
    level: "info",
    message: "compaction prune planned",
    attributes: {
      "session.commit": "flag",
      "session.targets": "count",
      "session.reclaim": "count",
      "session.scanned": "count",
    },
    content: "none",
    file: "packages/core/src/session/compaction.ts",
  },
  "session.compaction.resume.failed": {
    level: "warn",
    message: "resuming after a manual compaction failed",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session.ts",
  },
  "session.compaction.stale.rejected": {
    level: "warn",
    message: "stale session compaction rejected",
    attributes: {
      "session.id": "correlate",
      "session.compaction.id": "correlate",
      "session.prefix.seq": "count",
      "session.hash.expected": "correlate",
      "session.hash.actual": "correlate",
    },
    content: "correlated",
    file: "packages/core/src/session/history.ts",
  },
  "session.compaction.fingerprint.failed": {
    level: "warn",
    message: "the compaction prefix fingerprint could not be read, so the prefix is hashed instead",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session/history.ts",
  },
  "session.context.ceiling.exceeded": {
    level: "warn",
    message: "the packed request is over the model's prompt ceiling; refusing to dispatch it as measured",
    attributes: {
      "session.id": "correlate",
      "session.prompt.tokens": "count",
      "session.prompt.ceiling": "count",
      "session.prompt.overrun": "count",
      "session.context.size": "count",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.media.limit.learned": {
    level: "info",
    message: "endpoint image cap learned from its own refusal",
    attributes: {
      "session.id": "correlate",
      "media.limit": "count",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.repetition.disabled": {
    level: "info",
    message: "endpoint rejects repetition_penalty; the unattended floor is now omitted",
    attributes: {
      "session.id": "correlate",
      "provider.endpoint": "text",
    },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.affinity.enabled": {
    level: "info",
    message: "endpoint requires a session header; the learned header is now sent",
    attributes: {
      "session.id": "correlate",
      "provider.endpoint": "text",
    },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.provider.slow": {
    level: "info",
    message: "provider produced no first event within its bound; the turn stays on this model",
    attributes: {
      "session.id": "correlate",
      "provider.model": "text",
      "session.provider.message": "text",
    },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.request.footprint": {
    level: "debug",
    message: "outgoing request footprint",
    attributes: {
      "session.id": "correlate",
      "request.bytes.total": "count",
      "request.bytes.system": "count",
      "request.bytes.messages": "count",
      "request.bytes.tools": "count",
      "request.count.system": "count",
      "request.count.messages": "count",
      "request.count.tools": "count",
      "request.tools.share.percent": "count",
      "request.tokens.estimated": "count",
      "request.count.media": "count",
      "request.media.pixels": "count",
      "request.tools.largest.bytes": "count",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.prompt.blocks": {
    level: "debug",
    message: "system prompt, block by block",
    attributes: {
      "session.id": "correlate",
      "prompt.tokens": "count",
      "prompt.chars": "count",
      "prompt.blocks": "count",
      "prompt.largest": "id",
      "prompt.largest.tokens": "count",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.context.estimate.drift": {
    level: "debug",
    message: "context: one exact provider request against that response's own prompt count",
    attributes: {
      "session.id": "correlate",
      "provider.id": "correlate",
      "model.id": "correlate",
      "session.prompt.reported": "flag",
      "session.prompt.tokens": "count",
      "session.estimated.tokens": "count",
      "session.estimate.comparable": "flag",
      "session.estimate.ratio": "count",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.control.operator": {
    level: "info",
    message: "session under operator control — Nova is not responding",
    attributes: { "session.id": "correlate" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.doom.streak.detected": {
    level: "info",
    message: "doom-loop failure streak",
    attributes: {
      "session.id": "correlate",
      "session.tool": "id",
      "session.target": "text",
      count: "count",
    },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.stuck.escalated": {
    level: "warn",
    message: "stuck counter reached its threshold — forcing a full compaction",
    attributes: {
      "session.id": "correlate",
      "stuck.count": "count",
      "stuck.threshold": "count",
    },
    content: "correlated",
    file: "packages/core/src/nudge-service.ts",
  },
  "session.drain.exit": {
    level: "info",
    message: "exit(result) recorded — stopping the drain",
    attributes: { "session.id": "correlate", step: "count" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.worker.yielded": {
    level: "info",
    message: "session worker yielded to queued work",
    attributes: { "session.id": "correlate" },
    content: "correlated",
    file: "packages/novaclaw/src/session-worker/execution.ts",
  },
  "session.drain.failed": {
    level: "error",
    message: "failed to drain session",
    attributes: { "session.id": "correlate", "session.cause": "fault", "session.classification": "correlate" },
    content: "user",
    file: "packages/core/src/session/execution/local.ts",
  },
  "session.settlement.refused.recovery": {
    level: "warn",
    message: "refused terminal settlement while provider recovery remained",
    attributes: { "session.id": "correlate" },
    content: "correlated",
    file: "packages/core/src/session/execution/local.ts",
  },
  "session.drive.continue": {
    level: "info",
    message: "self-drive continuation",
    attributes: { "session.id": "correlate", round: "count" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.drive.sleep": {
    level: "info",
    message: "self-drive paused before an environment recheck",
    attributes: { "session.id": "correlate", milliseconds: "count" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.drive.modechanged": {
    level: "info",
    message: "self-drive ended because the session is no longer unattended",
    attributes: { "session.id": "correlate" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.finish.arm": {
    level: "info",
    message: "finish chain reached",
    attributes: {
      "session.id": "correlate",
      "session.finish.empty": "flag",
      "session.finish.announced": "flag",
      "session.finish.tools": "flag",
      "session.finish.calls": "count",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.finish.audit": {
    level: "info",
    message: "exit request completion audit",
    attributes: {
      "session.id": "correlate",
      "session.finish.audit.yes": "flag",
      "session.finish.audit.no": "flag",
      "session.finish.audit.unknown": "flag",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.finish.audit.failed": {
    level: "warn",
    message: "exit request completion audit failed",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.finish.audit.unusable": {
    level: "warn",
    message: "exit request completion audit could not read a verdict",
    attributes: { "session.id": "correlate", "session.finish.audit.reason": "id" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.finish.set.branch": {
    level: "info",
    message: "set-completion branch entered",
    attributes: { "session.id": "correlate", "session.set.asked": "flag", "session.set.calls": "count" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.drive.hydrated": {
    level: "debug",
    message: "worker hydrated the session's cross-drain drive facts from the host",
    attributes: { "session.id": "correlate", "drive.opened": "count", "drive.barren": "count" },
    content: "correlated",
    file: "packages/novaclaw/src/session-worker/services.ts",
  },
  "session.finish.set.considered": {
    level: "info",
    message: "set-completion check ran",
    attributes: {
      "session.id": "correlate",
      "session.set.available": "count",
      "session.set.opened": "count",
      "session.set.rounds": "count",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.interrupted.resumed": {
    level: "info",
    message: "resumed runs a crash interrupted",
    attributes: { "session.resumed": "count", "session.paused": "count" },
    content: "none",
    file: "packages/core/src/session/boot-recovery.ts",
  },
  "session.finish.shells.restart": {
    level: "info",
    message: "steered back to running background shell jobs",
    attributes: { "session.id": "correlate", "session.shells.running": "count" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.drive.goal.unavailable": {
    level: "warn",
    message: "durable self-drive goal unavailable",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.drive.plan.unavailable": {
    level: "warn",
    message: "durable self-drive plan unavailable",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.finish.recover": {
    level: "info",
    message: "finish recovery: provider truncated at its output-token limit",
    attributes: { "session.id": "correlate", step: "count", recoveries: "count" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.finish.recover.paused": {
    level: "warn",
    message: "finish recovery: truncated twice — pausing the drain",
    attributes: { "session.id": "correlate", step: "count" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.boot.recovery.held": {
    level: "info",
    message: "held a stopped session back from boot recovery",
    attributes: { "session.id": "correlate", "session.reason": "id" },
    content: "correlated",
    file: "packages/core/src/session/boot-recovery.ts",
  },
  "session.input.abandoned.resumed": {
    level: "info",
    message: "resumed queued input a previous process left behind",
    attributes: { "session.resumed": "count", "session.handedOff": "count" },
    content: "none",
    file: "packages/core/src/session/boot-recovery.ts",
  },
  "session.lease.stale.recovered": {
    level: "info",
    message: "reclassified execution leases abandoned by a dead host",
    attributes: { "session.recovered": "count" },
    content: "none",
    file: "packages/core/src/session/boot-recovery.ts",
  },
  "session.nudge.actions": {
    level: "info",
    message: "applied a nudge's pre-delivery actions",
    attributes: {
      "session.id": "correlate",
      "nudge.id": "correlate",
      "nudge.clear": "flag",
      "nudge.compact": "flag",
      "nudge.compact.break": "flag",
      "nudge.stop": "flag",
      "nudge.sleep.seconds": "count",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.nudge.judge.deferred": {
    level: "info",
    message: "skipped a nudge's model check: no current request prefix for this session",
    attributes: { "session.id": "correlate", "session.nudge.judge.prefix": "id" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.voice.waited": {
    level: "info",
    message: "the colleague waited for its reply to be spoken before its next step",
    attributes: { "session.id": "correlate", "session.voice.waited.ms": "count" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.visceral.ran": {
    level: "info",
    message: "the colleague took a visceral action by writing it inline, and was answered in place",
    attributes: {
      "session.id": "correlate",
      "session.visceral": "id",
      "session.visceral.channel": "id",
      "session.visceral.result": "id",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.like.note.failed": {
    level: "warn",
    message: "a like was saved but the note telling the colleague could not be delivered",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/server/src/handlers/session.ts",
  },
  "session.emotion.read": {
    level: "info",
    message: "asked the model which one emotion the last sentence of its reply carries, and each sentence's for an emotional voice",
    attributes: { "session.id": "correlate", "session.emotion": "id", "session.emotion.sentences": "id", "session.emotion.prefix": "id" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.nudge.claim.abandoned": {
    level: "warn",
    message: "a nudge check did not finish within its bound; the turn continued without this event's nudges",
    attributes: {
      "session.id": "correlate",
      "nudge.event": "text",
      "nudge.bound.ms": "count",
      "nudge.open.spans": "text",
    },
    content: "user",
    file: "packages/core/src/session/runner/bounded-claim.ts",
  },
  "session.nudge.quiet": {
    level: "debug",
    message: "withheld a repeated nudge from this session",
    attributes: { "session.id": "correlate", "nudge.suppressed": "count" },
    content: "correlated",
    file: "packages/core/src/nudge-service.ts",
  },
  "session.message.decode.failed": {
    level: "error",
    message: "failed to decode session message",
    attributes: { "session.id": "correlate", "session.message": "correlate", "session.ref": "id" },
    content: "correlated",
    file: "packages/server/src/handlers/session.ts",
  },
  "session.provider.attempt.retry": {
    level: "warn",
    message: "provider attempt failed — retrying",
    attributes: {
      "session.id": "correlate",
      attempt: "count",
      "session.attempts.max": "count",
      "session.provider.reason": "id",
      "session.provider.message": "text",
    },
    content: "user",
    file: "packages/core/src/session/runner/provider-dispatch.ts",
  },
  "session.provider.response.broken": {
    level: "warn",
    message: "provider response ended before its final frame",
    attributes: {
      "session.id": "correlate",
      "session.provider.reason": "id",
      "session.provider.message": "text",
    },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.provider.response.empty": {
    level: "warn",
    message: "provider returned an empty response",
    attributes: { "session.id": "correlate" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.provider.stalled": {
    level: "warn",
    message: "provider attempt kept streaming but never settled - model treated as unreachable",
    attributes: {
      "session.id": "correlate",
      "session.provider.reason": "id",
      "session.provider.message": "text",
    },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.provider.halted": {
    level: "warn",
    message: "provider rejected a non-retryable request — autonomous drive halted",
    attributes: { "session.id": "correlate" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.provider.stranded": {
    level: "warn",
    message: "a provider attempt never settled — its route filed as failed",
    attributes: {
      "session.id": "correlate",
      "model.stranded": "id",
      "model.stranded.recorded": "flag",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.quality.check.errored": {
    level: "warn",
    message: "quality check errored",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.quality.check.failed": {
    level: "info",
    message: "quality check FAILED — steering",
    attributes: { "session.id": "correlate", "session.quality.label": "text" },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.quality.check.passed": {
    level: "debug",
    message: "quality check passed",
    attributes: { "session.id": "correlate", "session.quality.label": "text" },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },

  "session.revert.clear.failed": {
    level: "error",
    message: "failed to clear session revert",
    attributes: {
      "session.id": "correlate",
      "session.ref": "id",
      "snapshot.operation": "id",
      "snapshot.error": "fault",
    },
    content: "user",
    file: "packages/server/src/handlers/session.ts",
  },
  "session.revert.stage.failed": {
    level: "error",
    message: "failed to stage session revert",
    attributes: {
      "session.id": "correlate",
      "session.ref": "id",
      "snapshot.operation": "id",
      "snapshot.error": "fault",
    },
    content: "user",
    file: "packages/server/src/handlers/session.ts",
  },
  "session.steer.stream.interrupted": {
    level: "info",
    message: "steer arrived mid-generation — cutting the stream",
    attributes: { "session.id": "correlate" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.strict.action.failed": {
    level: "warn",
    message: "strict action part failed",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session/runner/strict-drain.ts",
  },
  "session.strict.attempt.failed": {
    level: "error",
    message: "strict attempt failed",
    attributes: { "session.id": "correlate", attempt: "count", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session/runner/strict-drain.ts",
  },
  "session.strict.finalize.failed": {
    level: "error",
    message: "strict finalize failed",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session/runner/strict-drain.ts",
  },
  "session.strict.resume.failed": {
    level: "warn",
    message: "strict resume state unreadable",
    attributes: { "session.id": "correlate", "session.defect": "fault" },
    content: "user",
    file: "packages/core/src/session/runner/strict-drain.ts",
  },
  "session.strict.retention.failed": {
    level: "warn",
    message: "strict retention purge failed",
    attributes: { "session.id": "correlate", "session.defect": "fault" },
    content: "user",
    file: "packages/core/src/session/runner/strict-drain.ts",
  },
  "session.strict.summary.failed": {
    level: "warn",
    message: "strict summary failed",
    attributes: { "session.id": "correlate", "session.cause": "fault" },
    content: "user",
    file: "packages/core/src/session/runner/strict-drain.ts",
  },
  "community.dht.searched": {
    level: "info",
    message: "asked the public DHT who else is out there",
    attributes: { "community.peers": "count" },
    content: "none",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/community.ts",
  },
  "community.discovery.background": {
    level: "info",
    message: "background discovery round finished",
    attributes: { "community.asked": "count", "community.learned": "count", "community.announcements": "count" },
    content: "none",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/community.ts",
  },
  "community.discovery.failed": {
    level: "warn",
    message: "background discovery round failed",
    attributes: { "community.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/community.ts",
  },
  "community.announcement.stored": {
    level: "info",
    message: "stored a verified official announcement and passed it on",
    attributes: { "community.announcement": "id" },
    content: "none",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/community.ts",
  },
  "community.announcement.refused": {
    level: "warn",
    message: "refused an announcement that did not verify against the project keys",
    attributes: { "community.reason": "text" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/community.ts",
  },
  "community.answer.failed": {
    level: "warn",
    message: "answering a peer failed before any answer existed",
    attributes: { "community.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/community.ts",
  },
  "session.compaction.threshold": {
    level: "debug",
    message: "compaction: what the auto-trigger measured this turn, and whether it fires",
    attributes: {
      "session.id": "correlate",
      "compaction.estimated": "count",
      "compaction.estimation.margin": "count",
      "compaction.estimated-with-margin": "count",
      "compaction.estimate.mode": "id",
      "compaction.heuristic": "count",
      "compaction.anchor.reported": "count",
      "compaction.anchor.heuristic": "count",
      "compaction.anchor.delta": "count",
      "compaction.anchor.growth": "count",
      "compaction.anchor.low-confidence": "flag",
      "compaction.anchor.fallback": "id",
      "compaction.response.reserve": "count",
      "compaction.prefix-cache.retention": "count",
      "compaction.fixed": "count",
      "compaction.operation": "count",
      "compaction.window": "count",
      "compaction.threshold.percent": "count",
      "compaction.threshold": "count",
      "compaction.fires": "flag",
    },
    content: "correlated",
    file: "packages/core/src/session/compaction.ts",
  },
  "session.tool.summary.empty": {
    level: "warn",
    message: "tool-output summary: model returned an empty completion",
    attributes: { "session.id": "correlate", "session.summary.cap": "count" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.tool.textual.recovered": {
    level: "info",
    message: "textual tool-call recovery",
    attributes: { "session.id": "correlate", "session.tool.tell": "id", "session.tool.detail": "text" },
    content: "user",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.turn.empty.paused": {
    level: "warn",
    message:
      "The model produced two turns in a row with no reply and no tool call. This usually means the model server is dropping tool calls emitted on the reasoning channel — enable a reasoning parser (e.g. vLLM `--reasoning-parser`) or disable thinking for tool turns.",
    attributes: { "session.id": "correlate" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.turn.announced.recovered": {
    level: "info",
    message: "announced-but-uncalled tool re-prompted",
    attributes: { "session.id": "correlate" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.turn.empty.recovered": {
    level: "info",
    message: "empty-turn recovery",
    attributes: { "session.id": "correlate" },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.turn.stage.slow": {
    level: "warn",
    message: "a turn stage ran long",
    attributes: {
      "session.id": "correlate",
      "session.stage": "id",
      "session.stage.ms": "count",
      "session.stage.detail": "id",
      "session.stage.detail.ms": "count",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/llm.ts",
  },
  "session.maintenance.postrun.slow": {
    level: "warn",
    message: "post-run maintenance ran long",
    attributes: {
      "session.id": "correlate",
      "session.stage": "id",
      "session.stage.ms": "count",
      "session.maintenance.ms": "count",
    },
    content: "correlated",
    file: "packages/core/src/session/runner/maintenance.ts",
  },
  "session.wake.dropped": {
    level: "warn",
    message: "session wake dropped, no executor attached",
    attributes: { "session.id": "correlate" },
    content: "correlated",
    file: "packages/core/src/session/run-coordinator.ts",
  },
  "session.wake.held": {
    level: "info",
    message: "wake held: a person stopped this session, so nothing starts it",
    attributes: { "session.id": "correlate", "session.reason": "id" },
    content: "correlated",
    file: "packages/core/src/session/execution/local.ts",
  },
  "session.project.delivery.retry": {
    level: "warn",
    message: "project assignment notification queued for retry",
    attributes: { "project.fault": "fault" },
    content: "user",
    file: "packages/core/src/work-project/store.ts",
  },

  "snapshot.capture.failed": {
    level: "warn",
    message: "failed to capture snapshot",
    attributes: { "snapshot.cause": "fault" },
    content: "user",
    file: "packages/core/src/snapshot.ts",
  },

  "storage.artifact.body.refused": {
    level: "warn",
    message: "jh artifact body over the size cap, refused rather than truncated",
    attributes: { "storage.plan": "id", "storage.cap": "count", "storage.refused": "count" },
    content: "none",
    file: "packages/core/src/jh/store.ts",
  },

  "tool.adhoc.read.failed": {
    level: "warn",
    message: "adhoc session recipes unreadable",
    attributes: { "session.id": "correlate", "tool.cause": "fault" },
    content: "user",
    file: "packages/core/src/adhoc-tools/guidance.ts",
  },
  "tool.catalogue.index.unavailable": {
    level: "warn",
    message: "tool catalogue index unavailable, continuing with the live manifest",
    attributes: { "tool.cause": "fault" },
    content: "user",
    file: "packages/core/src/tool-catalogue-guidance.ts",
  },

  "tool.config.load.skipped": {
    level: "warn",
    message:
      "NOT LOADED: config-dir tool files were ignored. NovaClaw no longer runs third-party tool code inside its own process, so these files are NOT providing any tool to your sessions. MCP is the supported out-of-process tool seam: re-expose them as an MCP server and connect it with `novaclaw mcp add`. Delete the directory to silence this warning.",
    attributes: { "tool.directory": "path", "tool.files": "text", "tool.count": "count" },
    content: "user",
    file: "packages/novaclaw/src/tool/external-tool-source.ts",
  },
  "tool.config.scan.failed": {
    level: "debug",
    message: "could not scan config dir for retired tool files",
    attributes: { "tool.directory": "path", "tool.error": "fault" },
    content: "user",
    file: "packages/novaclaw/src/tool/external-tool-source.ts",
  },
  "tool.truncation.cleanup.failed": {
    level: "error",
    message: "truncation cleanup failed",
    attributes: { "tool.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/tool/truncate.ts",
  },

  "worktree.bootstrap.load.failed": {
    level: "error",
    message: "worktree bootstrap failed",
    attributes: { "worktree.directory": "path", "worktree.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/worktree/index.ts",
  },
  "worktree.checkout.failed": {
    level: "error",
    message: "worktree checkout failed",
    attributes: { "worktree.directory": "path", "worktree.cause": "text" },
    content: "user",
    file: "packages/novaclaw/src/worktree/index.ts",
  },
  "worktree.git.spawn.failed": {
    level: "error",
    message: "git could not be started",
    attributes: { "worktree.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/worktree/index.ts",
  },
  "worktree.bootstrap.run.failed": {
    level: "error",
    message: "worktree bootstrap failed",
    attributes: { "worktree.directory": "path", "worktree.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/worktree/index.ts",
  },
  "worktree.start.command.failed": {
    level: "error",
    message: "worktree start command failed",
    attributes: { "worktree.start.kind": "id", "worktree.directory": "path", "worktree.cause": "text" },
    content: "user",
    file: "packages/novaclaw/src/worktree/index.ts",
  },
  "worktree.start.spawn.failed": {
    level: "error",
    message: "worktree start command could not be started",
    attributes: { "worktree.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/worktree/index.ts",
  },
  "worktree.start.task.failed": {
    level: "error",
    message: "worktree start task failed",
    attributes: { "worktree.directory": "path", "worktree.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/worktree/index.ts",
  },

  "workspace.adapter.list.failed": {
    level: "warn",
    message: "workspace adapter list failed",
    attributes: { "workspace.adapter": "text", "workspace.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/control-plane/workspace.ts",
  },
  "workspace.adapter.remove.failed": {
    level: "error",
    message: "adapter not available when removing workspace",
    attributes: { "workspace.adapter": "text", "workspace.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/control-plane/workspace.ts",
  },
  "workspace.event.emit.failed": {
    level: "warn",
    message: "failed to emit global event",
    attributes: { "workspace.id": "correlate", "workspace.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/control-plane/workspace.ts",
  },
  "workspace.event.replay.failed": {
    level: "warn",
    message: "failed to replay global event",
    attributes: { "workspace.id": "correlate", "workspace.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/control-plane/workspace.ts",
  },
  "workspace.listener.run.failed": {
    level: "warn",
    message: "workspace listener failed",
    attributes: { "workspace.id": "correlate", "workspace.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/control-plane/workspace.ts",
  },
  "workspace.session.steal": {
    level: "info",
    message: "sync session stolen",
    attributes: { "session.id": "correlate", "workspace.id": "correlate" },
    content: "correlated",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/sync.ts",
  },
  "workspace.sync.complete": {
    level: "info",
    message: "workspace state fully synced",
    attributes: { "workspace.id": "correlate", "workspace.state": "id" },
    content: "correlated",
    file: "packages/novaclaw/src/server/shared/fence.ts",
  },
  "workspace.sync.connect.failed": {
    level: "warn",
    message: "failed to connect to global sync",
    attributes: { "workspace.name": "text", "workspace.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/control-plane/workspace.ts",
  },
  "workspace.sync.replay.ok": {
    level: "info",
    message: "sync replay complete",
    attributes: {
      "session.id": "correlate",
      "workspace.events": "count",
      "workspace.sequence.first": "count",
      "workspace.sequence.last": "count",
    },
    content: "correlated",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/sync.ts",
  },
  "workspace.sync.replay.start": {
    level: "info",
    message: "sync replay requested",
    attributes: {
      "session.id": "correlate",
      "workspace.events": "count",
      "workspace.sequence.first": "count",
      "workspace.sequence.last": "count",
      "workspace.directory": "path",
    },
    content: "user",
    file: "packages/novaclaw/src/server/routes/instance/httpapi/handlers/sync.ts",
  },
  "workspace.sync.wait": {
    level: "info",
    message: "waiting for workspace state",
    attributes: { "workspace.id": "correlate", "workspace.state": "id" },
    content: "correlated",
    file: "packages/novaclaw/src/server/shared/fence.ts",
  },
  "workspace.target.decode.failed": {
    level: "warn",
    message: "workspace target response decode failed",
    attributes: { "workspace.id": "correlate", "workspace.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/control-plane/workspace.ts",
  },
  "workspace.target.request.failed": {
    level: "warn",
    message: "workspace target request failed",
    attributes: { "workspace.id": "correlate", "workspace.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/control-plane/workspace.ts",
  },
  "workspace.target.response.rejected": {
    level: "warn",
    message: "workspace target request failed",
    attributes: { "workspace.id": "correlate", "workspace.http.status": "count", "workspace.body": "text" },
    content: "user",
    file: "packages/novaclaw/src/control-plane/workspace.ts",
  },
  "workspace.target.resolve.failed": {
    level: "warn",
    message: "workspace target failed",
    attributes: { "workspace.id": "correlate", "workspace.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/control-plane/workspace.ts",
  },
  "workspace.warp.sync.failed": {
    level: "warn",
    message: "session warp final source sync failed",
    attributes: { "workspace.id": "correlate", "session.id": "correlate", "workspace.cause": "fault" },
    content: "user",
    file: "packages/novaclaw/src/control-plane/workspace.ts",
  },
} as const satisfies Record<string, EventDeclaration>

export type EventKey = keyof typeof EVENTS

export type Attributes<K extends EventKey> = {
  readonly [Name in keyof (typeof EVENTS)[K]["attributes"]]: AttributeValue[(typeof EVENTS)[K]["attributes"][Name] &
    AttributeClass]
}

export const keys = (): ReadonlyArray<EventKey> => (Object.keys(EVENTS) as EventKey[]).sort()

export const KEY_GRAMMAR = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*){2,3}$/

export function keyFault(key: string): string | undefined {
  if (!KEY_GRAMMAR.test(key))
    return `"${key}" is not subsystem.object.action[.outcome] — 3 or 4 lowercase alphanumeric segments`
  const subsystem = key.slice(0, key.indexOf("."))
  if (!(subsystem in SUBSYSTEMS))
    return `"${key}" starts with "${subsystem}", which is not a declared subsystem — add it to SUBSYSTEMS or rename the key`
  return undefined
}

export function subsystemOf(key: EventKey): Subsystem
export function subsystemOf(key: string): Subsystem | undefined
export function subsystemOf(key: string): Subsystem | undefined {
  const first = key.slice(0, key.indexOf("."))
  return first in SUBSYSTEMS ? (first as Subsystem) : undefined
}

export function derivedContent(declaration: EventDeclaration): ContentClass {
  let worst: ContentClass = "none"
  for (const name of Object.values(declaration.attributes)) {
    const content = ATTRIBUTE_CLASSES[name].content
    if (CONTENT_ORDER[content] > CONTENT_ORDER[worst]) worst = content
  }
  return worst
}

export const mayEgress = (key: EventKey): boolean => EVENTS[key].content === "none"

export * as LogEvents from "./log-events"
