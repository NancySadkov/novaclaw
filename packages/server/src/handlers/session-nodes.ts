import { NovaGarb } from "@novaclaw/core/novagarb/service"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionEffectiveConfig } from "@novaclaw/core/session/effective-config"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { SessionComponentRegistry } from "@novaclaw/core/session/component-registry"
import { SessionPresence } from "@novaclaw/core/session/presence"
import { SessionReceipt } from "@novaclaw/core/session/receipt"
import { SessionTags } from "@novaclaw/core/session/tags"

export const SESSION_HANDLER_NODES = [
  AgentConfigStore.node,
  SessionV2.node,
  SessionTags.node,
  SessionEffectiveConfig.node,
  SessionExecutionAttempt.node,
  SessionComponentRegistry.node,
  SessionReceipt.node,
  SessionPresence.node,
  SessionExecution.node,
  NovaGarb.node,
  SettingsConfigStore.node,
] as const
