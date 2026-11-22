export * as EventManifest from "./event-manifest"

import { AppEvent } from "./app-event"
import { AgentCoordinationEvent } from "./agent-coordination-event"
import { Catalog } from "./catalog"
import { Durable } from "./durable-event-manifest"
import { Event } from "./event"
import { FileSystem } from "./filesystem"
import { FileSystemWatcher } from "./filesystem-watcher"
import { InstanceEvent } from "./instance-event"
import { Integration } from "./integration"
import { McpEvent } from "./mcp-event"
import { Messenger } from "./messenger"
import { ModelsDev } from "./models-dev"
import { Plugin } from "./plugin"
import { Pty } from "./pty"
import { Reference } from "./reference"
import { SessionCompactionEvent } from "./session-compaction-event"
import { NovaGarbEvent } from "./novagarb-event"
import { SessionEvent } from "./session-event"
import { SessionPresence } from "./session-presence"
import { SessionVisceral } from "./session-visceral"
import { SessionStatusEvent } from "./session-status-event"
import { SessionTags } from "./session-tags"
import { SessionTodo } from "./session-todo"
import { SessionRecordEvent } from "./session-record-event"
import { VcsEvent } from "./vcs-event"
import { WorkspaceEvent } from "./workspace-event"
import { WorktreeEvent } from "./worktree-event"

const recordDurableDefinitions = SessionRecordEvent.Definitions.filter((definition) => definition.durable !== undefined)
const recordLiveDefinitions = SessionRecordEvent.Definitions.filter((definition) => definition.durable === undefined)

const coreDefinitions = Event.inventory(...recordDurableDefinitions, ...SessionEvent.Definitions)

const foundationDefinitions = Event.inventory(
  ...ModelsDev.Event.Definitions,
  ...Integration.Event.Definitions,
  ...Catalog.Event.Definitions,
  ...coreDefinitions,
)

const featureDefinitions = Event.inventory(
  ...AppEvent.Definitions,
  ...AgentCoordinationEvent.Definitions,
  ...FileSystem.Event.Definitions,
  ...Reference.Event.Definitions,
  ...Plugin.Event.Definitions,
  ...FileSystemWatcher.Event.Definitions,
  ...Pty.Event.Definitions,

  ...Messenger.Event.Definitions,
)

export const ServerDefinitions = Event.inventory(
  ...foundationDefinitions,
  ...recordLiveDefinitions,
  ...InstanceEvent.Definitions,
  ...featureDefinitions,
  ...SessionTodo.Event.Definitions,
  ...SessionTags.Event.Definitions,
  ...SessionPresence.Event.Definitions,
  ...SessionVisceral.Event.Definitions,
  ...McpEvent.Definitions,
  ...NovaGarbEvent.Definitions,
  ...SessionStatusEvent.Definitions,
  ...SessionCompactionEvent.Definitions,
  ...VcsEvent.Definitions,
  ...WorkspaceEvent.Definitions,
  ...WorktreeEvent.Definitions,
)

export const Definitions = ServerDefinitions
export const Latest = Event.latest(Definitions)
export { Durable }
