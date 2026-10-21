export * as ConfigAgentPlugin from "./agent"

import { define } from "../../plugin/internal"
import type { HostPluginContext as PluginContext } from "@novaclaw/plugin/v2/effect"
import { Effect } from "effect"
import { AgentV2 } from "../../agent"
import { AgentPlugin } from "../../plugin/agent"
import { AgentConfigStore } from "../../agent-config-store"
import { Config } from "../../config"
import { ConfigStoreWrite } from "../../config-store-write"
import { ConfigAgent } from "../agent"
import { ModelV2 } from "../../model"
import type { Permission } from "@novaclaw/schema/permission"

type AgentDraft = Parameters<Parameters<PluginContext["agent"]["transform"]>[0]>[0]

export const Plugin = define({
  id: "config-agent",
  capabilities: ["agentConfigStore", "config"],
  effect: Effect.fn(function* (ctx) {
    const config = yield* Config.Service
    const store = yield* AgentConfigStore.Service
    yield* ConfigStoreWrite.registerReload("agents", ctx.agent.reload)
    yield* ctx.agent.transform(
      Effect.fn(function* (draft) {
        const entries = yield* config.entries()
        const files = entries.filter((entry): entry is Config.Document => entry.type === "document")

        const global = files.flatMap((file) => file.info.permissions ?? [])
        const username = files.map((file) => file.info.username).findLast((name) => name?.trim())
        if (username && draft.get(AgentV2.OWNER_ID))
          draft.update(AgentV2.OWNER_ID, (agent) => {
            agent.name = username
          })
        const storedDefault = yield* store.getDefault()
        if (storedDefault !== undefined) draft.default(AgentV2.ID.make(storedDefault))
        for (const current of draft.list()) {
          draft.update(current.id, (agent) => agent.permissions.push(...global))
        }

        const stored = yield* store.agents()
        for (const [name, layers] of Object.entries(stored))
          for (const item of layers) applyItem(draft, AgentV2.ID.make(name), item, global)

        const paused = AgentV2.effectivePausedFromStored(stored)
        for (const agent of draft.list()) {
          const value = paused.has(String(agent.id))
          if (agent.paused !== value)
            draft.update(agent.id, (record) => {
              record.paused = value
            })
        }
      }),
    )

  }),
})

type AgentRecord = Parameters<Parameters<AgentDraft["update"]>[1]>[0]

function applyFields(agent: AgentRecord, agentID: AgentV2.ID, item: ConfigAgent.Info) {
  if (item.model !== undefined) {
    const model = ModelV2.parse(item.model)
    agent.model = { id: model.modelID, providerID: model.providerID, variant: agent.model?.variant }
  }
  if (item.variant !== undefined && agent.model !== undefined) {
    agent.model.variant = ModelV2.VariantID.make(item.variant)
  }
  if (item.system !== undefined) agent.system = item.system
  if (item.name !== undefined) agent.name = item.name
  if (item.title !== undefined) agent.title = item.title
  if (item.superior !== undefined) agent.superior = AgentV2.ID.make(item.superior)
  if (item.avatar !== undefined) agent.avatar = item.avatar
  if (item.horizonDays !== undefined) agent.horizonDays = item.horizonDays
  if (item.toolLabels !== undefined) agent.toolLabels = item.toolLabels
  if (item.needsTaxonomy !== undefined) agent.needsTaxonomy = item.needsTaxonomy
  if (item.description !== undefined) agent.description = item.description
  if (item.directory !== undefined) agent.directory = item.directory
  if (item.permissionMode !== undefined) agent.permissionMode = item.permissionMode
  if (item.strict !== undefined) agent.strict = item.strict
  if (item.shortChat !== undefined) agent.shortChat = item.shortChat
  const runtime = agent as unknown as Record<string, unknown>
  if (item.kind !== undefined) runtime["kind"] = item.kind
  if (item.operationMode !== undefined) runtime["operationMode"] = item.operationMode
  if (item.goal !== undefined) runtime["goal"] = item.goal
  if (item.teamCoordination !== undefined) runtime["teamCoordination"] = item.teamCoordination
  if (item.contextBudget !== undefined) runtime["contextBudget"] = item.contextBudget
  if (item.surgicalEdits !== undefined) runtime["surgicalEdits"] = item.surgicalEdits
  if (item.quality !== undefined) runtime["quality"] = item.quality
  if (item.qualityConfig !== undefined) runtime["qualityConfig"] = item.qualityConfig
  if (item.context !== undefined) runtime["context"] = item.context
  if (item.compaction !== undefined) runtime["compaction"] = item.compaction
  if (item.affective !== undefined) runtime["affective"] = item.affective
  if (item.tools !== undefined) runtime["tools"] = item.tools
  if (item.reasoningBudget !== undefined) agent.reasoningBudget = item.reasoningBudget
  if (item.maxToolTimeoutMs !== undefined) agent.maxToolTimeoutMs = item.maxToolTimeoutMs
  if (item.schedulerSliceMinutes !== undefined) agent.schedulerSliceMinutes = item.schedulerSliceMinutes
  if (item.noSubstitute !== undefined) agent.noSubstitute = item.noSubstitute
  if (item.runtimeHeartbeatMinutes !== undefined)
    (agent as unknown as Record<string, unknown>)["runtimeHeartbeatMinutes"] = item.runtimeHeartbeatMinutes
  if (item.mode !== undefined) agent.mode = item.mode
  if (item.hidden !== undefined) agent.hidden = item.hidden
  if (item.color !== undefined) agent.color = item.color
  if (item.steps !== undefined) agent.steps = item.steps
  if (item.permissions !== undefined) agent.permissions.push(...item.permissions)
  agent.permissions = AgentPlugin.withOwnScratch(agentID, agent.permissions)
}

function applyItem(draft: AgentDraft, agentID: AgentV2.ID, item: ConfigAgent.Info, global: Permission.Ruleset) {
  if (AgentV2.isProtected(agentID)) {
    const refused = AgentV2.protectedRefusedKeys(item as Record<string, unknown>, "operator")
    if (refused.length === 0) {
      if (draft.get(agentID) !== undefined) draft.update(agentID, (agent) => applyFields(agent, agentID, item))
    } else
      console.warn(
        `config: ignoring ${refused.map((key) => `"${key}"`).join(", ")} for "${agentID}" — it is this ` +
          `instance's governing agent. It is edited like any other officer, but it cannot be given a ` +
          `project folder, retired or cloned.`,
      )
    return
  }
  const exists = draft.get(agentID) !== undefined
  draft.update(agentID, (agent) => {
    if (!exists) {
      const officer = (item.mode ?? agent.mode) === "primary"
      agent.permissions.push(...AgentPlugin.floor({ scratchDirs: AgentPlugin.scratchDirsFor(agentID), officer }))
      agent.permissions.push(...global)
    }
    applyFields(agent, agentID, item)
  })
}
