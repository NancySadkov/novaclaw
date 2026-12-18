export * as ConfigAgentPlugin from "./agent"

import { define } from "../../plugin/internal"
import type { HostPluginContext as PluginContext } from "@novaclaw/plugin/v2/effect"
import { Effect } from "effect"
import { AgentV2 } from "../../agent"
import { AgentConfigStore } from "../../agent-config-store"
import { Config } from "../../config"
import { ConfigStoreWrite } from "../../config-store-write"
import { ConfigAgent } from "../agent"
import { ModelV2 } from "../../model"
import { Scratch } from "../../scratch"
import { Log } from "@novaclaw/schema/log"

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

        const storedDefault = yield* store.getDefault()
        if (storedDefault !== undefined) draft.default(AgentV2.ID.make(storedDefault))

        const stored = yield* store.agents()
        for (const [name, layers] of Object.entries(stored))
          for (const item of layers) applyItem(draft, AgentV2.ID.make(name), item)
        const operator = AgentConfigStore.operatorName(stored, yield* store.accountName())
        draft.update(AgentV2.OWNER_ID, (record) => {
          record.name = operator
        })

        for (const agent of draft.list()) {
          if (AgentV2.isProtected(String(agent.id)) || agent.service === true) continue
          const restoration = Scratch.restore(String(agent.id))
          if (restoration.kind === "restored")
            yield* Log.event("agent.scratch.restored", {
              "agent.id": String(agent.id),
              "agent.scratch.from": restoration.from,
              "agent.scratch.to": restoration.to,
            })
          if (restoration.kind === "held")
            yield* Log.event("agent.scratch.restore.held", {
              "agent.id": String(agent.id),
              "agent.scratch.from": restoration.from,
              "agent.scratch.to": restoration.to,
              "agent.fault": Log.fault(restoration.error),
            })
        }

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

function applyFields(agent: AgentRecord, item: ConfigAgent.Info) {
  if (item.model !== undefined) {
    const model = ModelV2.parse(item.model)
    agent.model = { id: model.modelID, providerID: model.providerID, variant: agent.model?.variant }
  }
  if (item.variant !== undefined && agent.model !== undefined) {
    agent.model.variant = ModelV2.VariantID.make(item.variant)
  }
  if (item.personality !== undefined) agent.personality = item.personality
  if (item.system !== undefined) agent.system = item.system
  if (item.name !== undefined) agent.name = item.name
  if (item.title !== undefined) agent.title = item.title
  if (item.superior !== undefined) agent.superior = AgentV2.ID.make(item.superior)
  if (item.avatar !== undefined) agent.avatar = item.avatar
  if (item.horizonDays !== undefined) agent.horizonDays = item.horizonDays
  if (item.scratchCleanup !== undefined) agent.scratchCleanup = item.scratchCleanup
  if (item.toolLabels !== undefined) agent.toolLabels = item.toolLabels
  if (item.needsTaxonomy !== undefined) agent.needsTaxonomy = item.needsTaxonomy
  if (item.description !== undefined) agent.description = item.description
  if (item.directory !== undefined) agent.directory = item.directory
  if (item.fullAccess !== undefined) agent.fullAccess = item.fullAccess
  if (item.strict !== undefined) agent.strict = item.strict
  if (item.exitReminders !== undefined) agent.exitReminders = item.exitReminders
  if (item.waitForInput !== undefined) agent.waitForInput = item.waitForInput
  if (item.toolClock !== undefined) agent.toolClock = item.toolClock
  if (item.wakeFeeling !== undefined) agent.wakeFeeling = item.wakeFeeling
  if (item.wakeMinutes !== undefined) agent.wakeMinutes = item.wakeMinutes
  if (item.wakeClock !== undefined) agent.wakeClock = item.wakeClock
  if (item.newDayFeeling !== undefined) agent.newDayFeeling = item.newDayFeeling
  if (item.perplexity !== undefined) agent.perplexity = item.perplexity
  if (item.perplexityThreshold !== undefined) agent.perplexityThreshold = item.perplexityThreshold
  if (item.perplexitySelfAssess !== undefined) agent.perplexitySelfAssess = item.perplexitySelfAssess
  if (item.geneStatistics !== undefined) agent.geneStatistics = item.geneStatistics
  if (item.introspection !== undefined) agent.introspection = item.introspection
  if (item.waitReply !== undefined) agent.waitReply = item.waitReply
  const runtime = agent as unknown as Record<string, unknown>
  if (item.kind !== undefined) runtime["kind"] = item.kind
  if (item.operationMode !== undefined) runtime["operationMode"] = item.operationMode
  if (item.goal !== undefined) runtime["goal"] = item.goal
  if (item.teamCoordination !== undefined) runtime["teamCoordination"] = item.teamCoordination
  if (item.contextBudget !== undefined) runtime["contextBudget"] = item.contextBudget
  if (item.surgicalEdits !== undefined) runtime["surgicalEdits"] = item.surgicalEdits
  if (item.quality !== undefined) runtime["quality"] = item.quality
  if (item.qualityConfig !== undefined) runtime["qualityConfig"] = item.qualityConfig
  if (item.voice !== undefined) runtime["voice"] = item.voice
  if (item.voiceName !== undefined) runtime["voiceName"] = item.voiceName
  if (item.voiceStyle !== undefined) runtime["voiceStyle"] = item.voiceStyle
  if (item.voiceEmotional !== undefined) runtime["voiceEmotional"] = item.voiceEmotional
  if (item.voiceAlways !== undefined) runtime["voiceAlways"] = item.voiceAlways
  if (item.visualDelivery !== undefined) runtime["visualDelivery"] = item.visualDelivery
  if (item.emojiReactions !== undefined) runtime["emojiReactions"] = item.emojiReactions
  if (item.touchDelivery !== undefined) runtime["touchDelivery"] = item.touchDelivery
  if (item.touchArrival !== undefined) runtime["touchArrival"] = item.touchArrival
  if (item.emotions !== undefined) runtime["emotions"] = item.emotions
  if (item.emotionVoice !== undefined) runtime["emotionVoice"] = item.emotionVoice
  if (item.emotionSynonyms !== undefined) runtime["emotionSynonyms"] = item.emotionSynonyms
  if (item.sensitivity !== undefined) runtime["sensitivity"] = item.sensitivity
  if (item.visceralMode !== undefined) runtime["visceralMode"] = item.visceralMode
  if (item.worldActions !== undefined) runtime["worldActions"] = item.worldActions
  if (item.visceralDiary !== undefined) runtime["visceralDiary"] = item.visceralDiary
  if (item.visceralReminders !== undefined) runtime["visceralReminders"] = item.visceralReminders
  if (item.visceralMessenger !== undefined) runtime["visceralMessenger"] = item.visceralMessenger
  if (item.visceralBlockOperator !== undefined) runtime["visceralBlockOperator"] = item.visceralBlockOperator
  if (item.visceralSound !== undefined) runtime["visceralSound"] = item.visceralSound
  if (item.visceralTools !== undefined) runtime["visceralTools"] = item.visceralTools
  if (item.soundAutoplay !== undefined) runtime["soundAutoplay"] = item.soundAutoplay
  if (item.outcomeWords !== undefined) runtime["outcomeWords"] = item.outcomeWords
  if (item.diaryPageChars !== undefined) runtime["diaryPageChars"] = item.diaryPageChars
  if (item.diaryKeywordsMin !== undefined) runtime["diaryKeywordsMin"] = item.diaryKeywordsMin
  if (item.diaryKeywordsMax !== undefined) runtime["diaryKeywordsMax"] = item.diaryKeywordsMax
  if (item.recentDiaryTokens !== undefined) runtime["recentDiaryTokens"] = item.recentDiaryTokens
  if (item.context !== undefined) runtime["context"] = item.context
  if (item.compaction !== undefined) runtime["compaction"] = item.compaction
  if (item.affective !== undefined) runtime["affective"] = item.affective
  if (item.tools !== undefined) runtime["tools"] = item.tools
  if (item.reasoningBudget !== undefined) agent.reasoningBudget = item.reasoningBudget
  if (item.maxToolTimeoutMs !== undefined) agent.maxToolTimeoutMs = item.maxToolTimeoutMs
  if (item.schedulerSliceMinutes !== undefined) agent.schedulerSliceMinutes = item.schedulerSliceMinutes
  if (item.noSubstitute !== undefined) agent.noSubstitute = item.noSubstitute
  if (item.runtimeHeartbeatMinutes !== undefined) agent.runtimeHeartbeatMinutes = item.runtimeHeartbeatMinutes
  if (item.stuckCompactionThreshold !== undefined) agent.stuckCompactionThreshold = item.stuckCompactionThreshold
  if (item.unansweredMessageNudges !== undefined) agent.unansweredMessageNudges = item.unansweredMessageNudges
  if (item.colleagueMessageIntervalMinutes !== undefined)
    agent.colleagueMessageIntervalMinutes = item.colleagueMessageIntervalMinutes
  if (item.adhocTools !== undefined) agent.adhocTools = [...item.adhocTools]
  if (item.mode !== undefined) agent.mode = item.mode
  if (item.hidden !== undefined) agent.hidden = item.hidden
  if (item.color !== undefined) agent.color = item.color
  if (item.steps !== undefined) agent.steps = item.steps
}

function applyItem(draft: AgentDraft, agentID: AgentV2.ID, item: ConfigAgent.Info) {
  if (AgentV2.isProtected(agentID)) {
    const refused = AgentV2.protectedRefusedKeys(item as Record<string, unknown>, "operator")
    if (refused.length === 0) {
      if (draft.get(agentID) !== undefined) draft.update(agentID, (agent) => applyFields(agent, item))
    } else
      console.warn(
        `config: ignoring ${refused.map((key) => `"${key}"`).join(", ")} for "${agentID}" — it is this ` +
          `instance's governing agent. It is edited like any other officer, but it cannot be given a ` +
          `project folder, retired or cloned.`,
      )
    return
  }
  draft.update(agentID, (agent) => applyFields(agent, item))
}
