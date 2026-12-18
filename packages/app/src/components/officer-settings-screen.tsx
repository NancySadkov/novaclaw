import { AgentV2 } from "@novaclaw/core/agent"
import { parseTokenCount } from "@/utils/token-count"
import type { ConfigV2Agent } from "@novaclaw/sdk/v2/client"
import { createEffect, createMemo, createSignal, For, lazy, Show, Suspense } from "solid-js"
import { createMediaQuery } from "@solid-primitives/media"
import { Tabs as KobalteTabs } from "@kobalte/core/tabs"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { SessionDrive } from "@novaclaw/core/session/runner/drive"
import { Switch as SwitchToggle } from "@novaclaw/ui/v2/switch-v2"
import { useConfirm } from "@/components/dialog-confirm"
import { useDirectoryPicker } from "@/components/directory-picker"
import { displayName as folderDisplayName } from "@/pages/layout/helpers"
import { Icon } from "@novaclaw/ui/v2/icon"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { showToast } from "@/utils/toast"
import { failureDescription } from "@/utils/failure-copy"
import { sessionExportFilename } from "@/components/session/session-context-export"
import { JSON_FILE, PLAIN_TEXT, saveFile } from "@/utils/save-file"
import { listSessions, startChat } from "@/apps/agent-list"
import { OfficerPrompt } from "@novaclaw/core/officer-prompt"
import { modelRef, parseModelRef } from "@/apps/agent-model"
import { useModels } from "@/context/models"
import { cloneAgent, isProtectedAgentCloneRefusal } from "@/apps/agent-clone"
import { chatFor, chatToClear } from "@/apps/roster-live"
import { GOVERNING_ID, displayName, isColleague, superiorCandidates, type AgentLike } from "@/apps/contacts"
import { DEFAULT_HORIZON_DAYS } from "@novaclaw/schema/scratch-horizon"
import { useBeforeLeave, useLocation, useNavigate, type BeforeLeaveEventArgs } from "@solidjs/router"
import { AgentPortrait } from "@/components/agent-portrait"
import { AGENT_AVATAR_TYPES, removeAgentAvatar, uploadAgentAvatar } from "@/apps/agent-avatar"
import { isAgentPortraitURL } from "@/apps/agent-portrait"
import { AgentHelpDialog } from "@/components/agent-help-dialog"
import { useDialog } from "@novaclaw/ui/context/dialog"
import { useTabs } from "@/context/tabs"
import { RequiresLevel } from "@/context/expertise"
import { ServerConnection } from "@/context/server"
import { SettingsNudgesV2 } from "@/components/settings-v2/nudges"
import { SettingsScheduleV2 } from "@/components/settings-v2/schedule"
import { PresetFieldV2 } from "@/components/settings-v2/parts/preset-field"
import { SettingsListV2 } from "@/components/settings-v2/parts/list"
import { SettingsRowV2 } from "@/components/settings-v2/parts/row"
import { SettingsExplainV2 } from "@/components/settings-v2/explain"
import { OfficerRecipes } from "@/components/officer-recipes"
import { OfficerContext } from "@/components/settings-v2/officer-context"
import { OfficerQuality } from "@/components/settings-v2/officer-quality"
import { OfficerMessengers } from "@/components/settings-v2/officer-messengers"
import { OfficerVoice } from "@/components/settings-v2/officer-voice"
import * as OperatorName from "@novaclaw/core/operator/name"
import { OfficerTrain } from "@/components/settings-v2/officer-train"
import { OfficerDiary, OfficerEmojiDelivery, OfficerEmotionWords, OfficerTouchDelivery, OfficerVisceralMode, OfficerVisualDelivery } from "@/components/settings-v2/officer-delivery"
import { OfficerEmotions } from "@/components/settings-v2/officer-emotions"
import { OfficerFeelings, feelsEmotions } from "@/components/settings-v2/officer-feelings"
import { type OfficerSettingsTab } from "@/apps/officer-settings-href"
import {
  CORE_TOOLS,
  officerCapabilities,
  withComputerUse,
  withToolOverride,
} from "@/apps/officer-capabilities"
import type { Recipe as AdhocRecipe } from "@/components/settings-v2/tools-draft"
import { planSettingsCopy } from "@/apps/agent-settings-copy"
import { AgentRemoteChat } from "@/components/agent-remote-chat"
import { PERSONALITY_FORMAT, parseOfficerPersonality, type OfficerPersonality } from "@/apps/agent-personality"
import { switchType } from "@/utils/fs-api"
import { createSettledResource } from "@/utils/settled-resource"
import {
  classify,
  classifyRequirement,
  isBelow,
  REQUIREMENTS,
  taxonomyLabel,
  type Requirement,
} from "@/components/model-taxonomy"

const MODE_CHOICES = ["interactive", "agent", "chat", "human"] as const
type OfficerMode = (typeof MODE_CHOICES)[number]

const mergeDraft = (stored: Record<string, unknown>, touched: Record<string, unknown>): Record<string, unknown> => {
  const next = { ...stored }
  for (const [key, value] of Object.entries(touched)) {
    if (value === undefined) continue
    if (value === "") delete next[key]
    else if (typeof value === "number" && !Number.isFinite(value)) continue
    else next[key] = value
  }
  return next
}
const numTouched = (raw: string | undefined): number | "" | undefined => {
  if (raw === undefined) return undefined
  if (raw.trim() === "") return ""
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : Number.NaN
}
const tokensTouched = (raw: string | undefined): number | "" | undefined => {
  if (raw === undefined) return undefined
  if (raw.trim() === "") return ""
  return parseTokenCount(raw) ?? Number.NaN
}
const textTouched = (raw: string | undefined): string | undefined => {
  if (raw === undefined) return undefined
  return raw.trim() === "" ? "" : raw.trim()
}



const OfficerStatsPanel = lazy(() =>
  import("@/components/officer-stats-panel").then(({ OfficerStatsPanel }) => ({ default: OfficerStatsPanel })),
)

export function OfficerSettingsScreen(props: {
  agentID: string
  initialTab?: OfficerSettingsTab
  statsSession?: string
  onDismiss: () => void
  onChanged?: () => void
}) {
  const language = useLanguage()
  const dialogStack = useDialog()
  const tabs = useTabs()
  const serverKey = () => {
    const current = conn()
    return current ? ServerConnection.key(current) : undefined
  }
  const confirm = useConfirm()
  const navigate = useNavigate()
  const location = useLocation()
  const pickDirectory = useDirectoryPicker()
  const global = useGlobal()
  const server = useServer()
  const sync = useServerSync()

  const conn = createMemo(() => server.current ?? global.servers.list()[0])
  const ctx = createMemo(() => {
    const current = conn()
    return current ? global.ensureServerCtx(current) : undefined
  })
  const agents = () => ctx()?.agents.list()
  const agent = createMemo<AgentLike | undefined>(() => (agents() ?? []).find((row) => row.id === props.agentID))
  const operatorName = () => OperatorName.nameIn(agents() ?? [], () => OperatorName.FALLBACK_NAME)
  const pausedBySuperior = createMemo(() => {
    const self = agent()
    if (self?.paused !== true) return false
    const superior = self.superior ?? GOVERNING_ID
    return superior !== self.id && (agents() ?? []).some((row) => row.id === superior && row.paused === true)
  })
  const capabilities = createMemo(() => officerCapabilities(agent()?.config as Record<string, unknown> | undefined))

  const governing = createMemo(() => props.agentID === GOVERNING_ID)
  const owner = createMemo(() => props.agentID === "owner")
  const fixedIdentity = () => governing() || owner()

  const name = createMemo(() => agent()?.name?.trim() || displayName(props.agentID))

  const [renamed, setRenamed] = createSignal<string | undefined>()
  const [title, setTitle] = createSignal<string | undefined>()
  const [job, setJob] = createSignal<string | undefined>()
  const [personality, setPersonality] = createSignal<string | undefined>()
  const [avatarFile, setAvatarFile] = createSignal<File | undefined>()
  const [avatarRemoved, setAvatarRemoved] = createSignal(false)
  const [horizonDays, setHorizonDays] = createSignal<string | undefined>()
  const [scratchCleanup, setScratchCleanup] = createSignal<boolean | undefined>()
  const [model, setModel] = createSignal<string | undefined>()
  const [reasoningBudget, setReasoningBudget] = createSignal<string | undefined>()
  const [maxToolTimeoutMinutes, setMaxToolTimeoutMinutes] = createSignal<string | undefined>()
  const [runtimeHeartbeatMinutes, setRuntimeHeartbeatMinutes] = createSignal<string | undefined>()
  const [schedulerSliceMinutes, setSchedulerSliceMinutes] = createSignal<string | undefined>()
  const [noSubstitute, setNoSubstitute] = createSignal<boolean | undefined>()
  const [unansweredMessageNudges, setUnansweredMessageNudges] = createSignal<boolean | undefined>()
  const [exitReminders, setExitReminders] = createSignal<boolean | undefined>()
  const [waitForInput, setWaitForInput] = createSignal<boolean | undefined>()
  const [waitReply, setWaitReply] = createSignal<string | undefined>()
  const [colleagueMessageIntervalMinutes, setColleagueMessageIntervalMinutes] = createSignal<string | undefined>()
  const [needsTaxonomy, setNeedsTaxonomy] = createSignal<string | undefined>()
  const [superior, setSuperior] = createSignal<string | undefined>()
  const [directory, setDirectory] = createSignal<string | undefined>()
  const [posture, setPosture] = createSignal<"agent" | "chat" | "human" | undefined>()
  const [fullAccess, setFullAccess] = createSignal<boolean | undefined>()
  const [strict, setStrict] = createSignal<boolean | undefined>()
  const [operationMode, setOperationMode] = createSignal<"interactive" | "unattended" | undefined>()
  const [goal, setGoal] = createSignal<string | undefined>()
  const [teamCoordination, setTeamCoordination] = createSignal<boolean | undefined>()
  const [surgicalEdits, setSurgicalEdits] = createSignal<boolean | undefined>()
  const [affective, setAffective] = createSignal<boolean | undefined>()
  const [strictVerification, setStrictVerification] = createSignal<boolean | undefined>()
  const [strictRecovery, setStrictRecovery] = createSignal<boolean | undefined>()
  const [strictEditingAids, setStrictEditingAids] = createSignal<boolean | undefined>()
  const [strictBudgetSteering, setStrictBudgetSteering] = createSignal<boolean | undefined>()
  const [strictAttempts, setStrictAttempts] = createSignal<string | undefined>()
  const [strictWallMinutes, setStrictWallMinutes] = createSignal<string | undefined>()
  const [strictExecutionTokens, setStrictExecutionTokens] = createSignal<string | undefined>()
  const [strictReasoningTokens, setStrictReasoningTokens] = createSignal<string | undefined>()
  const [affTemperature, setAffTemperature] = createSignal<string | undefined>()
  const [affExtended, setAffExtended] = createSignal<boolean | undefined>()
  const [stuckThreshold, setStuckThreshold] = createSignal<string | undefined>()
  const [horizonAdd, setHorizonAdd] = createSignal("")
  const [copySource, setCopySource] = createSignal<string | undefined>()
  const [toolLabels, setToolLabels] = createSignal<boolean | undefined>()
  const [computerUse, setComputerUse] = createSignal<boolean | undefined>()
  const models = useModels()
  const [saving, setSaving] = createSignal(false)
  type SettingsTab = OfficerSettingsTab
  const [activeTab, setActiveTab] = createSignal<SettingsTab>(props.initialTab ?? "work")
  const [feelingsPage, setFeelingsPage] = createSignal<"feelings" | "emotions">("feelings")
  const desktopSettings = createMediaQuery("(min-width: 768px)")
  let tabList: HTMLElement | undefined
  createEffect(() => {
    activeTab()
    if (desktopSettings() || !tabList) return
    const selected = tabList.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    selected?.scrollIntoView({ block: "nearest", inline: "nearest" })
  })
  const hasStats = () => !owner() && postureValue() !== "human"
  createEffect(() => {
    if (activeTab() === "stats" && !hasStats()) setActiveTab("work")
    if ((activeTab() === "viscerals" || activeTab() === "feelings" || activeTab() === "diary" || activeTab() === "genome") && postureValue() === "human") setActiveTab("work")
    if (feelingsPage() === "emotions" && !feelsEmotions(agent()?.config as Record<string, unknown> | undefined)) setFeelingsPage("feelings")
  })
  const settingsTabs = () => [
    ...(hasStats() ? [{ id: "stats" as const, label: "Stats", icon: "status" as const }] : []),
    { id: "work" as const, label: "Work", icon: "task" as const },
    { id: "capabilities" as const, label: "Capabilities", icon: "shield" as const },
    { id: "profile" as const, label: "Profile", icon: "user" as const },
    { id: "mind" as const, label: "Mind", icon: "brain" as const },
    ...(postureValue() !== "human"
      ? [
          { id: "viscerals" as const, label: "Viscerals", icon: "face-smile" as const },
          { id: "feelings" as const, label: "Feelings", icon: "excite" as const },
          { id: "diary" as const, label: "Diary", icon: "pencil-line" as const },
          { id: "genome" as const, label: "Genome", icon: "cpu" as const },
        ]
      : []),
    { id: "delivery" as const, label: "Delivery", icon: "speaker" as const },
    { id: "context" as const, label: "Context", icon: "archive" as const },
    { id: "quality" as const, label: "Quality", icon: "checklist" as const },
    { id: "nudges" as const, label: "Nudges", icon: "prompt" as const },
    ...(postureValue() === "agent" ? [{ id: "schedule" as const, label: "Schedule", icon: "calendar" as const }] : []),
  ]
  const openHelp = () => void dialogStack.showScoped(() => <AgentHelpDialog onDismiss={() => dialogStack.close()} />)

  const nameValue = () => renamed() ?? agent()?.name ?? displayName(props.agentID)
  const titleValue = () => title() ?? agent()?.title ?? ""
  const jobValue = () => job() ?? agent()?.system ?? OfficerPrompt.DEFAULT_OFFICER_PROMPT
  const defaultPersonality = () => (postureValue() === "agent" ? OfficerPrompt.DEFAULT_PERSONALITY : "")
  const personalityValue = () => personality() ?? agent()?.personality ?? defaultPersonality()
  const customPersonality = () => {
    const trimmed = personalityValue().trim()
    return trimmed === "" || trimmed === OfficerPrompt.DEFAULT_PERSONALITY ? undefined : trimmed
  }
  const directoryValue = () => {
    const draft = directory()
    if (draft !== undefined) return draft.trim() === "" ? undefined : draft
    const stored = (agent()?.config?.["directory"] as string | undefined)?.trim()
    return stored ? stored : undefined
  }
  const postureValue = (): "agent" | "chat" | "human" => {
    if (owner()) return "human"
    const draft = posture()
    if (draft !== undefined) return draft
    return AgentV2.kindOf(agent()?.config)
  }
  const fullAccessValue = () => fullAccess() ?? capabilities().fullAccess
  const operationModeValue = () =>
    operationMode() ??
    ((agent()?.config?.["operationMode"] as string | undefined) === "unattended" ? "unattended" : "interactive")
  const modeValue = (): OfficerMode =>
    postureValue() === "agent" ? (operationModeValue() === "unattended" ? "agent" : "interactive") : postureValue()
  const selectMode = (mode: OfficerMode) => {
    setPosture(mode === "interactive" ? "agent" : mode)
    setOperationMode(mode === "agent" ? "unattended" : "interactive")
    if (mode === "chat" || mode === "human") setDirectory("")
  }
  const goalValue = () => goal() ?? (agent()?.config?.["goal"] as string | undefined) ?? ""
  const teamCoordinationValue = () => teamCoordination() ?? agent()?.config?.["teamCoordination"] !== false
  const standingValue = (draft: boolean | undefined, key: string, fallback: boolean) =>
    draft ?? (agent()?.config?.[key] as boolean | undefined) ?? fallback
  const surgicalEditsValue = () => standingValue(surgicalEdits(), "surgicalEdits", false)
  type LooseStruct = Record<string, string | number | boolean | undefined>
  const strictStored = () => (agent()?.config?.["strict"] ?? {}) as LooseStruct
  const affStored = (): LooseStruct => {
    const raw = agent()?.config?.["affective"]
    return typeof raw === "boolean" ? { enabled: raw } : ((raw ?? {}) as LooseStruct)
  }
  const structNumber = (value: string | number | boolean | undefined): string =>
    typeof value === "number" ? String(value) : ""
  const strictValue = () => strict() ?? (strictStored().enabled as boolean | undefined) ?? false
  const affectiveValue = () => affective() ?? (affStored().enabled as boolean | undefined) ?? false
  const strictLever = (draft: boolean | undefined, key: string) =>
    draft ?? (strictStored()[key] as boolean | undefined) ?? true
  const strictVerificationValue = () => strictLever(strictVerification(), "verification")
  const strictRecoveryValue = () => strictLever(strictRecovery(), "recovery")
  const strictEditingAidsValue = () => strictLever(strictEditingAids(), "editingAids")
  const strictBudgetSteeringValue = () => strictLever(strictBudgetSteering(), "budgetSteering")
  const strictAttemptsValue = () => strictAttempts() ?? structNumber(strictStored().attempts)
  const strictWallMinutesValue = () => strictWallMinutes() ?? structNumber(strictStored().wallMinutes)
  const strictExecutionTokensValue = () => strictExecutionTokens() ?? structNumber(strictStored().executionTokens)
  const strictReasoningTokensValue = () => strictReasoningTokens() ?? structNumber(strictStored().reasoningTokens)
  const affTemperatureValue = () => affTemperature() ?? structNumber(affStored().temperature)
  const affExtendedValue = () => affExtended() ?? (affStored().extended as boolean | undefined) ?? false
  const stuckThresholdValue = (): string => {
    const draft = stuckThreshold()
    if (draft !== undefined) return draft
    const stored = agent()?.config?.["stuckCompactionThreshold"]
    return typeof stored === "number" ? String(stored) : ""
  }
  const parsedStuckThreshold = (): number | undefined => {
    const draft = stuckThreshold()
    if (draft === undefined) return undefined
    const value = Number(draft)
    return Number.isFinite(value) && value >= 1 ? Math.floor(value) : undefined
  }
  const parseDraftNumber = (raw: string | undefined): number | "" | undefined => {
    if (raw === undefined) return undefined
    if (raw.trim() === "") return ""
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : Number.NaN
  }
  const inRangeInt = (value: number | "" | undefined, min: number, max: number) =>
    value === undefined || value === "" || (Number.isSafeInteger(value) && value >= min && value <= max)
  const strictAttemptsValid = () => inRangeInt(parseDraftNumber(strictAttemptsValue()), 1, 8)
  const strictWallMinutesValid = () => {
    const parsed = parseDraftNumber(strictWallMinutesValue())
    return parsed === undefined || parsed === "" || (Number.isFinite(parsed) && parsed >= 1 && parsed <= 480)
  }
  const strictTokenValid = (raw: string) => {
    const parsed = tokensTouched(raw)
    return parsed === undefined || parsed === "" || (Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 131_072)
  }
  const strictExecutionTokensValid = () => strictTokenValid(strictExecutionTokensValue())
  const strictReasoningTokensValid = () => strictTokenValid(strictReasoningTokensValue())
  const affTemperatureValid = () => {
    const parsed = parseDraftNumber(affTemperatureValue())
    return parsed === undefined || parsed === "" || (Number.isFinite(parsed) && parsed >= 0)
  }

  const officerTools = () => capabilities().tools
  const officerRecipes = () => (agent()?.config?.["adhocTools"] ?? []) as AdhocRecipe[]
  const horizonSuggestions = createMemo(() => {
    const stored = new Set(Object.keys(officerTools()))
    return [...CORE_TOOLS].filter((name) => !stored.has(name)).sort((left, right) => left.localeCompare(right))
  })
  const writeOfficer = async (patch: Record<string, unknown>) => {
    const target = props.agentID
    try {
      await sync().updateConfig({ agents: { [target]: patch } } as never)
      props.onChanged?.()
    } catch (error) {
      showToast({ variant: "error", title: language.t("agentConfig.saveFailed"), description: failureDescription(error) })
    }
  }
  const setHorizonTool = (name: string, enabled: boolean | undefined) => {
    const target = props.agentID
    const next = withToolOverride(officerTools(), name, enabled)
    if (Object.keys(next).length === 0 && (agent()?.config?.["tools"] as unknown) !== undefined) {
      void sync()
        .removeConfig([["agents", target, "tools"]])
        .then(() => props.onChanged?.())
        .catch((error: unknown) =>
          showToast({ variant: "error", title: language.t("agentConfig.saveFailed"), description: failureDescription(error) }),
        )
      return
    }
    void writeOfficer({ tools: next })
  }

  const computerUseValue = () => computerUse() ?? capabilities().computerUse
  const computerTools = () => withComputerUse(officerTools(), computerUse() !== false)
  const workspacePath = () => {
    const raw = (agent() as unknown as { readonly workspace?: unknown } | undefined)?.workspace
    return typeof raw === "string" && raw.trim() ? raw.trim() : undefined
  }

  const folderLabel = () => {
    const folder = directoryValue()
    return folder ? folderDisplayName({ worktree: folder }) : language.t("agentConfig.folderScratch")
  }
  const pickFolder = () => {
    const current = conn()
    if (current === undefined) return
    pickDirectory({
      server: current,
      title: language.t("agentConfig.folderPick"),
      onSelect: (result) => {
        const picked = Array.isArray(result) ? result[0] : result
        if (picked) setDirectory(picked)
      },
    })
  }
  const toolLabelsValue = () => toolLabels() ?? agent()?.toolLabels ?? true
  const modelValue = () => {
    const chosen = model()
    if (chosen !== undefined) return chosen
    const bound = agent()?.model
    return bound ? modelRef(bound) : ""
  }
  const runnableModels = createMemo(() =>
    models.list().filter((item) => models.enabled({ providerID: item.provider.id, modelID: item.id })).filter((item) => item.lora === undefined || item.lora.agent === props.agentID),
  )
  const modelChoice = (item: {
    readonly provider: { readonly id: string }
    readonly id: string
    readonly name?: string
  }) => ({
    key: modelRef({ providerID: item.provider.id, id: item.id }),
    value: modelRef({ providerID: item.provider.id, id: item.id }),
    label: item.name ?? item.id,
  })
  const blockedKind = (value: string): "switched-off" | "unavailable" | undefined => {
    if (value === "") return undefined
    const ref = parseModelRef(value)
    if (ref === undefined) return undefined
    const listed = models.list().some((item) => item.provider.id === ref.providerID && item.id === ref.id)
    if (!listed) return "unavailable"
    if (!models.enabled({ providerID: ref.providerID, modelID: ref.id })) return "switched-off"
    return undefined
  }
  const modelBlocked = createMemo<
    { readonly value: string; readonly kind: "switched-off" | "unavailable" } | undefined
  >(() => {
    const value = modelValue()
    const kind = blockedKind(value)
    return kind === undefined ? undefined : { value, kind }
  })
  const withBlockedCurrent = (options: { key: string; value: string; label: string }[], current: string) => {
    if (models.list().length === 0) return options
    if (current === "" || options.some((option) => option.value === current)) return options
    return [
      ...options,
      {
        key: current,
        value: current,
        label:
          blockedKind(current) === "switched-off"
            ? language.t("agentConfig.modelSwitchedOff", { model: current })
            : language.t("agentConfig.modelUnavailable", { model: current }),
      },
    ]
  }
  const modelOptions = createMemo(() =>
    withBlockedCurrent(
      [
        { key: "inherit", value: "", label: language.t("agentConfig.modelInherit") },
        ...runnableModels().map(modelChoice),
      ],
      modelValue(),
    ),
  )
  const integerValue = (draft: string | undefined, key: string, fallback: number) => {
    if (draft !== undefined) return draft
    const stored = agent()?.config?.[key]
    return typeof stored === "number" ? String(stored) : String(fallback)
  }
  const runtimeHeartbeatMinutesValue = () => integerValue(runtimeHeartbeatMinutes(), "runtimeHeartbeatMinutes", 60)
  const unansweredMessageNudgesValue = () =>
    unansweredMessageNudges() ?? agent()?.config?.["unansweredMessageNudges"] !== false
  const exitRemindersValue = () => exitReminders() ?? agent()?.config?.["exitReminders"] !== false
  const waitForInputValue = () => waitForInput() ?? agent()?.config?.["waitForInput"] !== false
  const waitReplyValue = () => {
    const stored = agent()?.config?.["waitReply"]
    return waitReply() ?? (stored === undefined ? SessionDrive.WAIT_REPLY_DEFAULT : String(stored))
  }
  const colleagueMessageIntervalMinutesValue = () =>
    integerValue(colleagueMessageIntervalMinutes(), "colleagueMessageIntervalMinutes", 60)
  const parsedColleagueMessageIntervalMinutes = () => {
    const parsed = Number(colleagueMessageIntervalMinutesValue())
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : Number.NaN
  }
  const parsedRuntimeHeartbeatMinutes = () => {
    const parsed = Number(runtimeHeartbeatMinutesValue())
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : Number.NaN
  }
  const schedulerSliceMinutesValue = () => {
    const chosen = schedulerSliceMinutes()
    if (chosen !== undefined) return chosen
    const stored = (agent()?.config as Record<string, unknown> | undefined)?.["schedulerSliceMinutes"]
    return typeof stored === "number" ? String(stored) : ""
  }
  const parsedSchedulerSliceMinutes = () => {
    const value = schedulerSliceMinutesValue().trim()
    if (value === "") return undefined
    const minutes = Number(value)
    return Number.isSafeInteger(minutes) && minutes > 0 ? minutes : Number.NaN
  }
  const noSubstituteValue = () =>
    noSubstitute() ?? (agent()?.config as Record<string, unknown> | undefined)?.["noSubstitute"] === true
  const horizonDaysValue = () => integerValue(horizonDays(), "horizonDays", DEFAULT_HORIZON_DAYS)
  const scratchCleanupValue = () => scratchCleanup() ?? agent()?.config?.["scratchCleanup"] !== false
  const parsedHorizonDays = () => {
    const value = Number(horizonDaysValue())
    return Number.isSafeInteger(value) && value > 0 ? value : Number.NaN
  }
  const reasoningBudgetValue = () => {
    const chosen = reasoningBudget()
    if (chosen !== undefined) return chosen
    const stored = (agent()?.config as Record<string, unknown> | undefined)?.["reasoningBudget"]
    return typeof stored === "number" || stored === "unlimited" ? String(stored) : ""
  }
  const parsedReasoningBudget = (): number | "unlimited" | undefined => {
    const value = reasoningBudgetValue().trim()
    if (value === "") return undefined
    if (value === "unlimited") return "unlimited"
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : Number.NaN
  }
  const reasoningBudgetValid = () => !Number.isNaN(parsedReasoningBudget())
  const reasoningBudgetOptions = () => {
    const sizes = ["0", ...Array.from({ length: 11 }, (_, step) => String(64 * 2 ** step))]
    const current = reasoningBudgetValue().trim()
    const listed = current === "" || current === "unlimited" || sizes.includes(current) ? sizes : [...sizes, current]
    return ["", ...listed.toSorted((a, b) => Number(a) - Number(b)), "unlimited"]
  }
  const maxToolTimeoutMinutesValue = () => {
    const chosen = maxToolTimeoutMinutes()
    if (chosen !== undefined) return chosen
    const stored = (agent()?.config as Record<string, unknown> | undefined)?.["maxToolTimeoutMs"]
    return typeof stored === "number" ? String(stored / 60_000) : ""
  }
  const parsedMaxToolTimeoutMs = () => {
    const value = maxToolTimeoutMinutesValue().trim()
    if (value === "") return undefined
    const milliseconds = Number(value) * 60_000
    return Number.isSafeInteger(milliseconds) && milliseconds > 0 ? milliseconds : Number.NaN
  }
  const maxToolTimeoutValid = () => !Number.isNaN(parsedMaxToolTimeoutMs())
  const superiorValue = () => superior() ?? agent()?.superior ?? ""
  const boundTaxonomy = createMemo(() => {
    const ref = parseModelRef(modelValue())
    if (ref === undefined) return undefined
    const found = models.list().find((item) => item.id === ref.id && item.provider.id === ref.providerID) as
      | { taxonomy?: string }
      | undefined
    return found === undefined ? undefined : classify(found.taxonomy)
  })
  const NO_REQUIREMENT = "none"
  const requirementOptions: readonly (Requirement | typeof NO_REQUIREMENT)[] = [NO_REQUIREMENT, ...REQUIREMENTS]
  const needsTaxonomyValue = (): Requirement | typeof NO_REQUIREMENT => {
    const chosen = needsTaxonomy()
    if (chosen !== undefined) return classifyRequirement(chosen) ?? NO_REQUIREMENT
    const declared = (agent()?.config as Record<string, unknown> | undefined)?.["needsTaxonomy"]
    return typeof declared === "string" ? (classifyRequirement(declared) ?? NO_REQUIREMENT) : NO_REQUIREMENT
  }
  const superiorOptions = createMemo(() => [
    { key: "nova", value: "", label: language.t("agentConfig.superiorNova") },
    ...superiorCandidates(agents() ?? [], props.agentID).map((candidate) => ({
      key: candidate.id,
      value: candidate.id,
      label: `${candidate.name?.trim() || displayName(candidate.id)} · ${candidate.title ?? language.t("agentConfig.noTitle")}`,
    })),
  ])
  const belowFloor = createMemo(() => {
    const needs = classifyRequirement(needsTaxonomyValue())
    const bound = boundTaxonomy()
    return needs !== undefined && bound !== undefined && isBelow(bound, needs)
  })
  const dirty = () =>
    renamed() !== undefined ||
    title() !== undefined ||
    job() !== undefined ||
    personality() !== undefined ||
    horizonDays() !== undefined ||
    scratchCleanup() !== undefined ||
    directory() !== undefined ||
    posture() !== undefined ||
    fullAccess() !== undefined ||
    strict() !== undefined ||
    operationMode() !== undefined ||
    goal() !== undefined ||
    teamCoordination() !== undefined ||
    toolLabels() !== undefined ||
    surgicalEdits() !== undefined ||
    affective() !== undefined ||
    strictVerification() !== undefined ||
    strictRecovery() !== undefined ||
    strictEditingAids() !== undefined ||
    strictBudgetSteering() !== undefined ||
    strictAttempts() !== undefined ||
    strictWallMinutes() !== undefined ||
    strictExecutionTokens() !== undefined ||
    strictReasoningTokens() !== undefined ||
    affTemperature() !== undefined ||
    affExtended() !== undefined ||
    computerUse() !== undefined ||
    needsTaxonomy() !== undefined ||
    model() !== undefined ||
    reasoningBudget() !== undefined ||
    maxToolTimeoutMinutes() !== undefined ||
    runtimeHeartbeatMinutes() !== undefined ||
    schedulerSliceMinutes() !== undefined ||
    noSubstitute() !== undefined ||
    unansweredMessageNudges() !== undefined ||
    exitReminders() !== undefined ||
    waitForInput() !== undefined ||
    waitReply() !== undefined ||
    colleagueMessageIntervalMinutes() !== undefined ||
    superior() !== undefined ||
    avatarFile() !== undefined ||
    avatarRemoved()

  const [busy, setBusy] = createSignal<"clone" | "retire" | "pause" | "copy" | undefined>()

  const sdk = () => ctx()?.sdk?.client?.v2
  const [sessionRows, sessionActions] = createSettledResource(sdk, (client) => listSessions(client))
  const [operatorAgent, operatorActions] = createSettledResource(sdk, async (client) => {
    const response = await client.operator.get()
    if (response.error !== undefined || response.data === undefined) throw new Error("operator unavailable")
    return response.data.agent
  })
  const isOperator = () => operatorAgent() === props.agentID
  const handOperator = async (to: string) => {
    const client = sdk()
    if (client === undefined) return
    if (
      to !== "owner" &&
      !(await confirm({
        title: language.t("agentConfig.operator.confirm.title", { name: name() }),
        description: language.t("agentConfig.operator.help", { name: name() }),
        confirmLabel: language.t("agentConfig.operator.make"),
      }))
    )
      return
    const response = await client.operator.set({ agent: to })
    if (response.error !== undefined || response.data === undefined) {
      const refusal = response.error as { message?: string } | undefined
      showToast({
        variant: "error",
        title: language.t("agentConfig.operator.failed"),
        description: refusal?.message ?? "",
      })
      return
    }
    operatorActions.mutate(response.data.agent)
  }
  const [createdSessionID, setCreatedSessionID] = createSignal<string | undefined>()
  const officerSessionID = () => createdSessionID() ?? chatFor(sessionRows() ?? [], props.agentID)?.id
  const exportOfficerPrompt = async () => {
    const sessionID = officerSessionID()
    const client = sdk()
    if (sessionID === undefined || client === undefined) {
      showToast({ variant: "default", title: language.t("context.export.promptEmpty") })
      return
    }
    try {
      const response = await client.session.promptCapture({ sessionID })
      const initial = response.data?.data?.initial
      if (initial === undefined) {
        showToast({ variant: "default", title: language.t("context.export.promptEmpty") })
        return
      }
      saveFile(sessionExportFilename(name(), "prompt"), initial, PLAIN_TEXT)
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }
  const ensureOfficerSession = async () => {
    const current = officerSessionID()
    if (current) return current
    const client = sdk()
    const id = props.agentID
    if (!client) return undefined
    const created = await startChat(client, { agentID: id, title: name() })
    if (created) {
      setCreatedSessionID(created)
      void sessionActions.refetch()
    }
    return created
  }

  let personalityInput: HTMLInputElement | undefined
  const exportPersonality = () => {
    const slug =
      nameValue()
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "officer"
    const personality: OfficerPersonality = {
      format: PERSONALITY_FORMAT,
      version: 1,
      profile: {
        name: nameValue(),
        title: titleValue(),
        ...(customPersonality() === undefined ? {} : { personality: customPersonality() }),
        job: jobValue(),
      },
    }
    saveFile(`${slug}-profile.json`, JSON.stringify(personality, null, 2) + "\n", JSON_FILE)
  }
  const importPersonality = async (file: File | undefined) => {
    if (!file) return
    const parsed = parseOfficerPersonality(await file.text())
    if (!parsed) {
      showToast({ variant: "error", title: "That is not a NovaClaw officer profile file" })
      return
    }
    if (parsed.profile.name !== undefined) setRenamed(parsed.profile.name)
    if (parsed.profile.title !== undefined) setTitle(parsed.profile.title)
    if (parsed.profile.personality !== undefined) setPersonality(parsed.profile.personality)
    if (parsed.profile.job !== undefined) setJob(parsed.profile.job)
    showToast({ variant: "success", title: "Profile loaded — review it before leaving" })
  }

  const copyCandidates = createMemo(() =>
    (agents() ?? []).filter((candidate) => candidate.id !== props.agentID && isColleague(candidate)),
  )
  const copyTuning = async () => {
    const target = props.agentID
    const prototypeID = copySource()
    if (prototypeID === undefined) return
    const source = (agents() ?? []).find((row) => row.id === prototypeID)
    if (source === undefined) return
    const plan = planSettingsCopy({
      prototypeID,
      targetID: target,
      source: (source.config ?? {}) as Record<string, unknown>,
    })
    if (Object.keys(plan.fragment).length === 0) {
      showToast({ variant: "default", title: `${source.name?.trim() || prototypeID} has no tuning to copy` })
      return
    }
    if (plan.replacesLists.length > 0) {
      const names = plan.replacesLists.join(", ")
      if (
        !(await confirm({
          title: `Copy ${names} too?`,
          description: `This replaces ${name()}'s own ${names} with ${source.name?.trim() || prototypeID}'s. Everything else copies silently.`,
          confirmLabel: "Copy tuning",
          destructive: true,
        }))
      )
        return
    }
    if (dirty() && !(await commitDraft())) return
    setBusy("copy")
    try {
      await sync().updateConfig({ agents: { [target]: plan.fragment } } as never)
      showToast({ variant: "success", title: `Tuned like ${source.name?.trim() || prototypeID}` })
      props.onChanged?.()
    } catch (error) {
      showToast({ variant: "error", title: language.t("agentConfig.saveFailed"), description: failureDescription(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const clone = async () => {
    if (dirty()) {
      if (!(await commitDraft())) return
      await ctx()?.agents.refetch()
    }
    const source = agent()
    if (source === undefined) return
    setBusy("clone")
    try {
      const plan = await cloneAgent({
        source,
        roster: agents() ?? [],
        random: Math.random,
        updateConfig: (patch) => sync().updateConfig(patch as never),
      })
      showToast({ variant: "success", title: language.t("agentConfig.clonedTitle", { name: plan.name }) })
      try {
        const client = sdk()
        const rows = client === undefined ? [] : await listSessions(client)
        tabs.followAgentChats(
          rows.map((row) => ({
            id: row.id,
            ...(row.agent === undefined ? {} : { agent: row.agent }),
            ...(row.parentID === undefined ? {} : { parentID: row.parentID }),
            archived: row.time.archived !== undefined,
          })),
        )
      } catch {
        // Deliberately swallowed — see above.
      }
      props.onChanged?.()
      props.onDismiss()
    } catch (error) {
      showToast(
        isProtectedAgentCloneRefusal(error)
          ? {
              title: language.t("agentConfig.cloneNovaTitle"),
              description: language.t("agentConfig.cloneNovaDescription"),
            }
          : { variant: "error", title: language.t("agentConfig.cloneFailed"), description: failureDescription(error) },
      )
    } finally {
      setBusy(undefined)
    }
  }

  const setPaused = async (paused: boolean) => {
    const id = props.agentID
    setBusy("pause")
    try {
      await sync().updateConfig({ agents: { [id]: { disabled: paused } } } as never)
      props.onChanged?.()
    } catch (error) {
      showToast({ variant: "error", title: language.t("agentConfig.pauseFailed"), description: failureDescription(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const retire = async () => {
    const id = props.agentID
    const client = sdk()
    if (client === undefined || fixedIdentity()) return
    if (
      !(await confirm({
        title: language.t("agentConfig.retire.confirm.title", { name: name() }),
        description: language.t("agentConfig.retire.confirm.description"),
        confirmLabel: language.t("agentConfig.retire.confirm.action"),
        destructive: true,
      }))
    )
      return
    if (dirty() && !(await commitDraft())) return
    setBusy("retire")
    try {
      await (client as never as { agent: { remove: (input: unknown) => Promise<{ error?: unknown }> } }).agent
        .remove({ agentID: id })
        .then((response) => {
          if (response.error) throw response.error
        })
      showToast({ variant: "success", title: language.t("agentConfig.retiredTitle", { name: name() }) })
      const retiredKey = serverKey()
      if (retiredKey) tabs.closeAgentTab(retiredKey, id)
      props.onChanged?.()
      props.onDismiss()
    } catch (error) {
      showToast({ variant: "error", title: language.t("agentConfig.retireFailed"), description: failureDescription(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const resetTab = async (tab: string, keys: string[], clear: () => void) => {
    const target = props.agentID
    const stored = (agent()?.config ?? {}) as Record<string, unknown>
    const set = keys.filter((key) => stored[key] !== undefined)
    if (set.length === 0) {
      clear()
      return
    }
    if (
      !(await confirm({
        title: language.t("agentConfig.resetTab.title", { tab }),
        description: language.t("agentConfig.resetTab.description", { tab }),
        confirmLabel: language.t("agentConfig.resetTab.action"),
        destructive: true,
      }))
    )
      return
    try {
      await sync().removeConfig(set.map((key) => ["agents", target, key]))
      clear()
      props.onChanged?.()
    } catch (error) {
      showToast({ variant: "error", title: language.t("agentConfig.resetTab.failed"), description: failureDescription(error) })
    }
  }

  const resetStrict = () =>
    void resetTab("Strict", ["strict"], () => {
      setStrict(undefined)
      setStrictVerification(undefined)
      setStrictRecovery(undefined)
      setStrictEditingAids(undefined)
      setStrictBudgetSteering(undefined)
      setStrictAttempts(undefined)
      setStrictWallMinutes(undefined)
      setStrictExecutionTokens(undefined)
      setStrictReasoningTokens(undefined)
    })
  const resetAffective = () =>
    void resetTab("Affective", ["affective"], () => {
      setAffective(undefined)
      setAffTemperature(undefined)
      setAffExtended(undefined)
    })

  const canSave = () =>
    agent() !== undefined &&
    busy() === undefined &&
    reasoningBudgetValid() &&
    maxToolTimeoutValid() &&
    strictAttemptsValid() &&
    strictWallMinutesValid() &&
    strictExecutionTokensValid() &&
    strictReasoningTokensValid() &&
    affTemperatureValid() &&
    !Number.isNaN(parsedRuntimeHeartbeatMinutes()) &&
    !Number.isNaN(parsedSchedulerSliceMinutes()) &&
    !Number.isNaN(parsedColleagueMessageIntervalMinutes()) &&
    !Number.isNaN(parsedHorizonDays())

  const save = async (): Promise<boolean> => {
    if (!canSave()) {
      showToast({
        variant: "error",
        title:
          agent() === undefined
            ? language.t("agentConfig.waitForLoad")
            : busy() !== undefined
              ? language.t("agentConfig.waitForAction")
              : language.t("agentConfig.invalidSettings"),
      })
      return false
    }
    const id = props.agentID
    setSaving(true)
    try {
      const requirement = classifyRequirement(needsTaxonomyValue())
      const binding: Pick<ConfigV2Agent, "model" | "needsTaxonomy"> & {
        reasoningBudget?: number | "unlimited"
        maxToolTimeoutMs?: number
        runtimeHeartbeatMinutes?: number
        schedulerSliceMinutes?: number
        noSubstitute?: boolean
        unansweredMessageNudges?: boolean
        exitReminders?: boolean
        waitForInput?: boolean
        waitReply?: string
        colleagueMessageIntervalMinutes?: number
        surgicalEdits?: boolean
      } = {
        ...(modelValue() === "" ? {} : { model: modelValue() }),
        ...(needsTaxonomy() === undefined || requirement === undefined ? {} : { needsTaxonomy: requirement }),
        ...(reasoningBudget() === undefined || parsedReasoningBudget() === undefined
          ? {}
          : { reasoningBudget: parsedReasoningBudget() }),
        ...(maxToolTimeoutMinutes() === undefined || parsedMaxToolTimeoutMs() === undefined
          ? {}
          : { maxToolTimeoutMs: parsedMaxToolTimeoutMs() }),
        ...(runtimeHeartbeatMinutes() === undefined
          ? {}
          : { runtimeHeartbeatMinutes: parsedRuntimeHeartbeatMinutes() }),
        ...(schedulerSliceMinutes() === undefined || parsedSchedulerSliceMinutes() === undefined
          ? {}
          : { schedulerSliceMinutes: parsedSchedulerSliceMinutes() }),
        ...(noSubstitute() === undefined ? {} : { noSubstitute: noSubstitute()! }),
        ...(unansweredMessageNudges() === undefined ? {} : { unansweredMessageNudges: unansweredMessageNudges()! }),
        ...(exitReminders() === undefined ? {} : { exitReminders: exitReminders()! }),
        ...(waitForInput() === undefined ? {} : { waitForInput: waitForInput()! }),
        ...(waitReply() === undefined ? {} : { waitReply: waitReply()!.trim() }),
        ...(colleagueMessageIntervalMinutes() === undefined
          ? {}
          : { colleagueMessageIntervalMinutes: parsedColleagueMessageIntervalMinutes() }),
        ...(surgicalEdits() === undefined ? {} : { surgicalEdits: surgicalEdits()! }),
      }
      const strictTouched =
        strict() !== undefined ||
        strictVerification() !== undefined ||
        strictRecovery() !== undefined ||
        strictEditingAids() !== undefined ||
        strictBudgetSteering() !== undefined ||
        strictAttempts() !== undefined ||
        strictWallMinutes() !== undefined ||
        strictExecutionTokens() !== undefined ||
        strictReasoningTokens() !== undefined
      const strictPatch = strictTouched
        ? mergeDraft(strictStored() as Record<string, unknown>, {
            enabled: strict(),
            verification: strictVerification(),
            recovery: strictRecovery(),
            editingAids: strictEditingAids(),
            budgetSteering: strictBudgetSteering(),
            attempts: numTouched(strictAttempts()),
            wallMinutes: numTouched(strictWallMinutes()),
            executionTokens: tokensTouched(strictExecutionTokens()),
            reasoningTokens: tokensTouched(strictReasoningTokens()),
          })
        : undefined
      const affectiveTouched =
        affective() !== undefined || affTemperature() !== undefined || affExtended() !== undefined
      const affectivePatch = affectiveTouched
        ? mergeDraft(affStored() as Record<string, unknown>, {
            enabled: affective(),
            temperature: numTouched(affTemperature()),
            extended: affExtended(),
          })
        : undefined
      await sync().updateConfig({
        agents: {
          [id]: {
            ...(renamed() === undefined && agent()?.name === undefined ? {} : { name: nameValue() }),
            ...(title() === undefined && agent()?.title === undefined ? {} : { title: titleValue() }),
            ...(job() === undefined && agent()?.system === undefined ? {} : { system: jobValue() }),
            ...(personality() === undefined || customPersonality() === undefined
              ? {}
              : { personality: customPersonality() }),
            ...(horizonDays() === undefined ? {} : { horizonDays: parsedHorizonDays() }),
            ...(scratchCleanup() === undefined ? {} : { scratchCleanup: scratchCleanup()! }),
            ...(fixedIdentity()
              ? {}
              : postureValue() !== "agent"
                ? { directory: "" }
                : directory() === undefined
                  ? {}
                  : { directory: directory()!.trim() }),
            ...(posture() === undefined ? {} : { kind: posture()! }),
            ...(fullAccess() === undefined ? {} : { fullAccess: fullAccess()! }),
            ...(strictPatch === undefined ? {} : { strict: strictPatch }),
            ...(affectivePatch === undefined ? {} : { affective: affectivePatch }),
            ...(parsedStuckThreshold() === undefined ? {} : { stuckCompactionThreshold: parsedStuckThreshold()! }),
            ...(operationMode() === undefined ? {} : { operationMode: operationMode()! }),
            ...(goal() === undefined ? {} : { goal: goalValue() }),
            ...(teamCoordination() === undefined ? {} : { teamCoordination: teamCoordination()! }),
            ...(toolLabels() === undefined ? {} : { toolLabels: toolLabels()! }),
            ...(computerUse() === undefined || Object.keys(computerTools()).length === 0
              ? {}
              : { tools: computerTools() }),
            ...(fixedIdentity() || superior() === undefined || superior() === "" ? {} : { superior: superior()! }),
            ...binding,
          },
        },
      } as never)
      if (operationMode() !== undefined) {
        const target = conn()
        const chat = chatToClear(sessionRows() ?? [], id, location.pathname)
        const folder = directoryValue() ?? workspacePath()
        if (target && chat && folder)
          await switchType(target.http, {
            directory: folder,
            sessionID: chat.id,
            type: operationMode() === "interactive" ? "interactive" : "goal-oriented",
          })
        else
          showToast({
            variant: "error",
            title: language.t("agentConfig.modeNotApplied"),
            description: language.t("agentConfig.modeNotAppliedWhy"),
          })
      }
      await sync().removeConfig([
        ...(model() === "" ? [["agents", id, "model"]] : []),
        ...(needsTaxonomy() === NO_REQUIREMENT ? [["agents", id, "needsTaxonomy"]] : []),
        ...(reasoningBudget() === "" ? [["agents", id, "reasoningBudget"]] : []),
        ...(maxToolTimeoutMinutes() === "" ? [["agents", id, "maxToolTimeoutMs"]] : []),
        ...(schedulerSliceMinutes()?.trim() === "" ? [["agents", id, "schedulerSliceMinutes"]] : []),
        ...(superior() === "" ? [["agents", id, "superior"]] : []),
        ...(personality() !== undefined && customPersonality() === undefined && agent()?.personality !== undefined
          ? [["agents", id, "personality"]]
          : []),
        ...(computerUse() !== undefined &&
        Object.keys(computerTools()).length === 0 &&
        agent()?.config?.["tools"] !== undefined
          ? [["agents", id, "tools"]]
          : []),
      ])
      const current = conn()
      if (current === undefined) throw new Error("No instance is connected")
      if (avatarFile() !== undefined) await uploadAgentAvatar(current.http, id, avatarFile()!)
      else if (avatarRemoved()) await removeAgentAvatar(current.http, id)
      setRenamed(undefined)
      setTitle(undefined)
      setJob(undefined)
      setPersonality(undefined)
      setAvatarFile(undefined)
      setAvatarRemoved(false)
      setHorizonDays(undefined)
      setScratchCleanup(undefined)
      setDirectory(undefined)
      setPosture(undefined)
      setFullAccess(undefined)
      setStrict(undefined)
      setOperationMode(undefined)
      setGoal(undefined)
      setTeamCoordination(undefined)
      setSurgicalEdits(undefined)
      setAffective(undefined)
      setStrictVerification(undefined)
      setStrictRecovery(undefined)
      setStrictEditingAids(undefined)
      setStrictBudgetSteering(undefined)
      setStrictAttempts(undefined)
      setStrictWallMinutes(undefined)
      setStrictExecutionTokens(undefined)
      setStrictReasoningTokens(undefined)
      setAffTemperature(undefined)
      setAffExtended(undefined)
      setComputerUse(undefined)
      setToolLabels(undefined)
      setModel(undefined)
      setReasoningBudget(undefined)
      setMaxToolTimeoutMinutes(undefined)
      setRuntimeHeartbeatMinutes(undefined)
      setSchedulerSliceMinutes(undefined)
      setNoSubstitute(undefined)
      setUnansweredMessageNudges(undefined)
      setExitReminders(undefined)
      setWaitForInput(undefined)
      setWaitReply(undefined)
      setColleagueMessageIntervalMinutes(undefined)
      setSuperior(undefined)
      setNeedsTaxonomy(undefined)
      props.onChanged?.()
      return true
    } catch (error) {
      showToast({ variant: "error", title: language.t("agentConfig.saveFailed"), description: failureDescription(error) })
      return false
    } finally {
      setSaving(false)
    }
  }

  let saveFlight: Promise<boolean> | undefined
  const commitDraft = () => {
    if (!saveFlight)
      saveFlight = save().finally(() => {
        saveFlight = undefined
      })
    return saveFlight
  }
  let pendingNavigation: BeforeLeaveEventArgs | undefined
  useBeforeLeave((event) => {
    if (!dirty() && !saving()) return
    event.preventDefault()
    pendingNavigation = event
    void commitDraft().then((saved) => {
      const navigation = pendingNavigation
      pendingNavigation = undefined
      if (saved) navigation?.retry(true)
    })
  })

  return (
    <div
      data-component="agent-settings"
      class="flex h-full w-full min-w-0 max-w-full flex-col overflow-hidden bg-v2-background-bg-base text-v2-text-text-base"
    >
      <div
        data-slot="agent-settings-header"
        class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-v2-border-border-base px-3 py-2 sm:px-4"
      >
        <button
          type="button"
          data-action="agent-config-back"
          class="-ml-1 flex size-7 shrink-0 items-center justify-center rounded-md text-v2-text-text-muted hover:bg-v2-background-bg-layer-02"
          aria-label={language.t("agentConfig.back")}
          title={language.t("agentConfig.back")}
          onClick={props.onDismiss}
        >
          <Icon name="chevron-left" size="normal" />
        </button>
        <AgentPortrait
          id={props.agentID}
          name={name()}
          avatar={agent()?.avatar}
          class="size-9 border border-v2-border-border-strong text-base"
        />
        <span class="min-w-0 flex-1">
          <span class="block truncate text-sm font-semibold">{name()}</span>
          <span class="block truncate text-xs text-v2-text-text-muted">
            {agent()?.title ?? language.t("agentConfig.noTitle")}
          </span>
        </span>
        <button
          type="button"
          class="shrink-0 rounded-md p-1.5 text-v2-text-text-faint hover:bg-v2-background-bg-layer-03 hover:text-v2-text-text-base"
          aria-label={language.t("agentHelp.title")}
          title={language.t("agentHelp.title")}
          onClick={() => openHelp()}
        >
          <Icon name="help" class="size-4" />
        </button>
        <Show when={saving()}>
          <span role="status" class="text-xs text-v2-text-text-muted">
            {language.t("agentConfig.saving")}
          </span>
        </Show>
        <div
          data-slot="agent-settings-actions"
          class="flex w-full flex-wrap items-center justify-end gap-1 sm:w-auto sm:shrink-0"
        >
          <Show when={!owner()}>
            <button
              type="button"
              data-action="agent-pause"
              class="rounded-md px-2.5 py-1.5 text-xs text-v2-text-text-muted hover:bg-v2-background-bg-layer-02 disabled:opacity-40"
              disabled={saving() || busy() !== undefined || agent() === undefined}
              title={pausedBySuperior() ? language.t("contacts.pausedBySuperiorHint") : undefined}
              onClick={() => void setPaused(agent()?.paused !== true)}
            >
              {busy() === "pause"
                ? language.t("agentConfig.pausing")
                : language.t(agent()?.paused === true ? "agentConfig.resume" : "agentConfig.pause")}
            </button>
          </Show>
          <Show when={!fixedIdentity()}>
            <button
              type="button"
              data-action="agent-clone"
              class="rounded-md px-2.5 py-1.5 text-xs text-v2-text-text-muted hover:bg-v2-background-bg-layer-02 disabled:opacity-40"
              disabled={saving() || busy() !== undefined || agent() === undefined}
              onClick={() => void clone()}
            >
              {busy() === "clone" ? language.t("agentConfig.cloning") : language.t("agentConfig.clone")}
            </button>
            <button
              type="button"
              data-action="agent-retire"
              class="rounded-md px-2.5 py-1.5 text-xs text-v2-state-fg-danger hover:bg-v2-background-bg-layer-02 disabled:opacity-40"
              disabled={saving() || busy() !== undefined || agent() === undefined}
              onClick={() => void retire()}
            >
              {busy() === "retire" ? language.t("agentConfig.retiring") : language.t("agentConfig.retire")}
            </button>
          </Show>
        </div>
      </div>

      <KobalteTabs
        value={activeTab()}
        onChange={(value) => setActiveTab(value as SettingsTab)}
        orientation={desktopSettings() ? "vertical" : "horizontal"}
        class="min-h-0 min-w-0 flex flex-1 flex-col overflow-hidden md:flex-row"
      >
        <KobalteTabs.List
          as="nav"
          data-slot="agent-settings-nav"
          ref={(element: HTMLElement) => {
            tabList = element
          }}
          onWheel={(event: WheelEvent & { currentTarget: HTMLElement }) => {
            const list = event.currentTarget
            if (
              desktopSettings() ||
              list.scrollWidth <= list.clientWidth ||
              Math.abs(event.deltaY) <= Math.abs(event.deltaX)
            )
              return
            list.scrollLeft += event.deltaY
            event.preventDefault()
          }}
          class="flex min-w-0 shrink-0 gap-1 overflow-x-auto border-b border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1 md:w-44 md:flex-col md:overflow-y-auto md:border-b-0 md:border-r md:px-2 md:py-3"
          aria-label="Officer settings"
        >
          <For each={settingsTabs()}>
            {(tab) => (
              <KobalteTabs.Trigger
                type="button"
                value={tab.id}
                data-active={activeTab() === tab.id}
                class={`flex min-h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-md border border-transparent px-2.5 text-left text-xs transition-colors md:min-h-9 ${
                  activeTab() === tab.id
                    ? "bg-v2-background-bg-layer-03 font-medium text-v2-text-text-base shadow-sm"
                    : "text-v2-text-text-muted hover:bg-v2-background-bg-layer-02 hover:text-v2-text-text-base"
                }`}
              >
                <Icon name={tab.icon} class="hidden size-4 shrink-0 sm:block" />
                <span>{tab.label}</span>
              </KobalteTabs.Trigger>
            )}
          </For>
        </KobalteTabs.List>
        <KobalteTabs.Content
          value={activeTab()}
          class="agent-settings-panels min-h-0 min-w-0 flex-1"
          classList={{
            "overflow-y-auto px-3 py-3 sm:px-4 md:px-5 md:py-4": activeTab() !== "stats",
            "overflow-hidden": activeTab() === "stats",
          }}
          data-active-tab={activeTab()}
        >
          <div class="mx-auto w-full" classList={{ "max-w-4xl": activeTab() !== "stats", "h-full": activeTab() === "stats" }}>
            <Show when={activeTab() === "stats" && hasStats() ? props.agentID : undefined} keyed>
              {(agentID) => (
                <section class="h-full min-h-0" data-settings-tab="stats" data-section="stats">
                  <Suspense>
                    <OfficerStatsPanel agentID={agentID} sessionID={props.statsSession} />
                  </Suspense>
                </section>
              )}
            </Show>
            <section class="agent-settings-card" data-section="profile" data-settings-tab="profile">
              {/* 🔴 NOVA'S PROFILE IS THE USER'S TO SHAPE, exactly like any other colleague's (owner
                  ruling 2026-09-15). The tree root is not a locked record — the whole editable form is
                  mounted for it. What IS fixed is named here rather than discovered by pressing a
                  control that refuses: the governing agent cannot be given a project folder, retired
                  or cloned. */}
              <Show when={governing()}>
                <p
                  data-section="governing-note"
                  class="mt-2 rounded-md bg-v2-background-bg-layer-02 px-3 py-2 text-[11px] leading-relaxed text-v2-text-text-faint"
                >
                  {language.t("agentConfig.governingNote")}
                </p>
              </Show>
              <label class="block text-xs text-v2-text-text-muted">
                {language.t("agentConfig.name")}
                <TextInputV2
                  class="mt-1"
                  value={nameValue()}
                  onInput={(event) => setRenamed(event.currentTarget.value)}
                />
              </label>
              {/* Why a rename is safe, said once where someone is about to do it. */}
              <label class="mt-3 block text-xs text-v2-text-text-muted">
                {language.t("agentConfig.jobTitle")}
                <TextInputV2
                  class="mt-1"
                  value={titleValue()}
                  onInput={(event) => setTitle(event.currentTarget.value)}
                  placeholder={language.t("agentConfig.jobTitlePlaceholder")}
                />
              </label>
              <label class="mt-3 block text-xs text-v2-text-text-muted">
                Job instructions
                <textarea
                  aria-label="Job instructions"
                  class="mt-1 min-h-24 w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1.5 text-sm"
                  value={jobValue()}
                  onInput={(event) => setJob(event.currentTarget.value)}
                  placeholder="What this officer is responsible for, and what a good result looks like."
                />
              </label>
              <div class="mt-4 flex flex-col gap-2 border-t border-v2-border-border-muted pt-4 sm:flex-row">
                <input
                  ref={(element) => (personalityInput = element)}
                  type="file"
                  accept="application/json,.json"
                  class="hidden"
                  onChange={(event) => {
                    void importPersonality(event.currentTarget.files?.[0])
                    event.currentTarget.value = ""
                  }}
                />
                <button
                  type="button"
                  data-action="agent-personality-import"
                  class="w-full rounded-md bg-v2-background-bg-layer-03 px-3 py-2 text-xs font-medium hover:bg-v2-background-bg-layer-02 sm:w-auto"
                  onClick={() => personalityInput?.click()}
                >
                  Import profile
                </button>
                <button
                  type="button"
                  data-action="agent-personality-export"
                  class="w-full rounded-md px-3 py-2 text-xs text-v2-text-text-muted hover:bg-v2-background-bg-layer-02 sm:w-auto"
                  onClick={exportPersonality}
                >
                  Export profile
                </button>
              </div>
              <p class="mt-2 text-[11px] leading-relaxed text-v2-text-text-faint">Exports identity, personality and job only.</p>
              {/* Why this is a profile field and not something you type into the chat. */}
              <div class="mt-3 text-xs text-v2-text-text-muted">
                {language.t("agentConfig.portrait")}
                <span class="mt-1 block text-[11px] text-v2-text-text-faint">
                  {language.t("agentConfig.portraitHint")}
                </span>
                <div class="mt-2 flex min-w-0 items-center gap-2">
                  <label
                    for="agent-portrait-file"
                    class="inline-flex shrink-0 cursor-pointer items-center rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-03 px-2.5 py-1.5 text-xs font-medium text-v2-text-text-base hover:bg-v2-background-bg-layer-02"
                  >
                    {language.t("agentConfig.portraitChoose")}
                  </label>
                  <span class="min-w-0 truncate text-xs text-v2-text-text-faint">
                    {avatarFile()?.name ?? language.t("agentConfig.portraitNone")}
                  </span>
                  <input
                    id="agent-portrait-file"
                    class="sr-only"
                    type="file"
                    accept={[...AGENT_AVATAR_TYPES].join(",")}
                    onChange={(event) => {
                      setAvatarFile(event.currentTarget.files?.[0])
                      setAvatarRemoved(false)
                    }}
                  />
                </div>
                <Show when={!avatarRemoved() && isAgentPortraitURL(agent()?.avatar)}>
                  <button
                    type="button"
                    class="mt-2 text-xs text-v2-text-text-accent hover:underline"
                    onClick={() => {
                      setAvatarFile(undefined)
                      setAvatarRemoved(true)
                    }}
                  >
                    {language.t("agentConfig.portraitRemove")}
                  </button>
                </Show>
              </div>
              <Show
                when={!fixedIdentity()}
                fallback={
                  <div class="mt-4 border-t border-v2-border-border-muted pt-4">
                    <div class="text-xs text-v2-text-text-muted">{language.t("agentConfig.superior")}</div>
                    <div class="mt-1 text-sm">
                      {operatorName()}
                      {owner() ? " (you)" : ""}
                    </div>
                  </div>
                }
              >
                <div class="mt-4 border-t border-v2-border-border-muted pt-4">
                  <label class="block text-xs text-v2-text-text-muted" for="agent-superior">
                    {language.t("agentConfig.superior")}
                  </label>
                  <SelectV2
                    id="agent-superior"
                    aria-label={language.t("agentConfig.superior")}
                    class="mt-1 w-full"
                    options={superiorOptions()}
                    current={
                      superiorOptions().find((option) =>
                        superiorValue() === GOVERNING_ID ? option.value === "" : option.value === superiorValue(),
                      ) ?? superiorOptions()[0]
                    }
                    value={(option) => option.key}
                    label={(option) => option.label}
                    onSelect={(option) => option && setSuperior(option.value)}
                  />
                  <p class="mt-1 text-[11px] text-v2-text-text-faint">
                    {language.t("agentConfig.superiorDescription")}
                  </p>
                </div>
              </Show>
            </section>

            <Show when={postureValue() !== "human"}>
              <section class="agent-settings-card" data-section="personality" data-settings-tab="profile">
                <h3 class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted">
                  Personality
                  <SettingsExplainV2 label="Personality">
                    {language.t("agentConfig.personalityHelp")}{" "}
                    {postureValue() === "agent"
                      ? language.t("agentConfig.personalityHelpAgent")
                      : language.t("agentConfig.personalityHelpOther")}
                  </SettingsExplainV2>
                </h3>
                <p class="mt-1 text-[11px] leading-relaxed text-v2-text-text-faint">
                  {language.t("agentConfig.personalityBrief")}
                </p>
                <textarea
                  aria-label="Personality"
                  data-field="personality"
                  class="mt-2 min-h-24 w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1.5 text-sm"
                  value={personalityValue()}
                  onInput={(event) => setPersonality(event.currentTarget.value)}
                  placeholder="Optional. Who this officer is, whatever the job: temperament, values, voice."
                />
              </section>
            </Show>

            <section class="agent-settings-card" data-section="model" data-settings-tab="mind">
              <h3 class="text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted">
                {language.t("agentConfig.mind")}
              </h3>
              {/* 🔴 The model belongs to the COLLEAGUE, not to the chat. A chat-scoped model made the
                same colleague clever in one conversation and poor in the next, for reasons the user
                could not see. A colleague has one mind. */}
              <SelectV2
                aria-label={language.t("agentConfig.mind")}
                class="mt-2 w-full"
                options={modelOptions()}
                current={modelOptions().find((option) => option.value === modelValue()) ?? modelOptions()[0]}
                value={(option) => option.key}
                label={(option) => option.label}
                onSelect={(option) => option && setModel(option.value)}
              />
              <Show when={modelBlocked()}>
                {(blocked) => (
                  <p class="mt-1 text-[11px] leading-relaxed text-v2-state-fg-warning">
                    {language.t(
                      blocked().kind === "switched-off"
                        ? "agentConfig.modelSwitchedOffHelp"
                        : "agentConfig.modelUnavailableHelp",
                      { model: blocked().value },
                    )}
                  </p>
                )}
              </Show>
              {/* The caption switch. ON is the shipped default, so this is an OPT-OUT — and it is what
                  the shell tool reads before refusing a call that carries no `title`. */}
              <div class="mt-3">
                <SettingsListV2>
                  <SettingsRowV2
                    title={language.t("agentConfig.toolLabels")}
                    description={language.t("agentConfig.toolLabelsBrief")}
                    info={language.t("agentConfig.toolLabelsHelp")}
                  >
                    <SwitchToggle
                      data-field="tool-labels"
                      checked={toolLabelsValue()}
                      onChange={(checked) => setToolLabels(checked)}
                    />
                  </SettingsRowV2>
                </SettingsListV2>
              </div>
              <label class="mt-3 block text-xs text-v2-text-text-muted" for="agent-reasoning-budget">
                {language.t("agentConfig.reasoningBudget")}
              </label>
              <SelectV2
                id="agent-reasoning-budget"
                aria-label={language.t("agentConfig.reasoningBudget")}
                class="mt-1 w-full"
                options={reasoningBudgetOptions()}
                current={reasoningBudgetValue()}
                value={(option) => option}
                label={(option) =>
                  option === ""
                    ? language.t("agentConfig.reasoningBudgetModel")
                    : option === "unlimited"
                      ? language.t("agentConfig.reasoningBudgetUnlimited")
                      : `${option} tokens`
                }
                onSelect={(option) => setReasoningBudget(option ?? "")}
              />
              <p class="mt-1 text-[11px] text-v2-text-text-faint">
                {reasoningBudgetValue().trim() === ""
                  ? language.t("agentConfig.reasoningBudgetDefault")
                  : parsedReasoningBudget() === 0
                    ? language.t("agentConfig.reasoningBudgetOff")
                    : parsedReasoningBudget() === "unlimited"
                      ? language.t("agentConfig.reasoningBudgetUnlimitedHelp")
                      : language.t("agentConfig.reasoningBudgetCustom", { tokens: reasoningBudgetValue() })}
              </p>
              {/* 🔴 The class this ROLE needs, which is a different statement from the model bound
                above. A colleague can end up on the instance default without anyone choosing it —
                its own model may be unavailable or have been failing — and a demanding role on a
                model of the wrong class does not error, it just gets things wrong. The requirement
                is what lets the colleague notice and SAY so. */}
              <div class="mt-3 flex items-center gap-1.5 text-xs text-v2-text-text-muted">
                <label for="agent-needs-taxonomy">{language.t("agentConfig.needsTaxonomy")}</label>
                <SettingsExplainV2 label={language.t("agentConfig.needsTaxonomy")}>
                  {language.t("agentConfig.needsTaxonomyHelp")}
                </SettingsExplainV2>
              </div>
              <p class="mt-1 text-[11px] text-v2-text-text-faint">{language.t("agentConfig.needsTaxonomyBrief")}</p>
              <SelectV2
                id="agent-needs-taxonomy"
                aria-label={language.t("agentConfig.needsTaxonomy")}
                class="mt-1 w-full"
                options={requirementOptions}
                current={needsTaxonomyValue()}
                value={(option) => option}
                label={(option) =>
                  option === NO_REQUIREMENT
                    ? language.t("agentConfig.needsTaxonomyNone")
                    : taxonomyLabel(language.t, option)
                }
                onSelect={(option) => setNeedsTaxonomy(option ?? NO_REQUIREMENT)}
              />
              <Show when={belowFloor()}>
                <p class="mt-1 text-[11px] text-v2-state-fg-warning">{language.t("agentConfig.needsTaxonomyBelow")}</p>
              </Show>
            </section>

            <Show when={postureValue() !== "human"}>
              <section class="agent-settings-card" data-section="visceral-mode" data-settings-tab="viscerals">
                <Show when={activeTab() === "viscerals" ? props.agentID : undefined} keyed>
                  {(id) => (
                    <OfficerVisceralMode
                      agentID={id}
                      name={() => agent()?.name}
                      config={() => agent()?.config as Record<string, unknown> | undefined}
                      onChanged={props.onChanged}
                    />
                  )}
                </Show>
              </section>
              <section class="agent-settings-card" data-section="feelings" data-settings-tab="feelings">
                <Show when={activeTab() === "feelings" ? props.agentID : undefined} keyed>
                  {(id) => (
                    <div class="flex flex-col gap-4">
                      <div class="flex gap-1" role="tablist" aria-label={language.t("officer.feelings.title")}>
                        <For each={["feelings", "emotions"] as const}>
                          {(page) => (
                            <button
                              type="button"
                              role="tab"
                              data-action={`officer-feelings-page-${page}`}
                              aria-selected={feelingsPage() === page}
                              disabled={page === "emotions" && !feelsEmotions(agent()?.config as Record<string, unknown> | undefined)}
                              title={page === "emotions" && !feelsEmotions(agent()?.config as Record<string, unknown> | undefined) ? language.t("officer.feelings.emotionsOff") : undefined}
                              class={`rounded-md px-3 py-1.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                                feelingsPage() === page
                                  ? "bg-v2-background-bg-layer-03 font-medium text-v2-text-text-base shadow-sm"
                                  : "text-v2-text-text-muted hover:bg-v2-background-bg-layer-02 hover:text-v2-text-text-base"
                              }`}
                              onClick={() => setFeelingsPage(page)}
                            >
                              {language.t(`officer.feelings.page.${page}`)}
                            </button>
                          )}
                        </For>
                      </div>
                      <Show
                        when={feelingsPage() === "emotions"}
                        fallback={
                          <OfficerFeelings
                            agentID={id}
                            config={() => agent()?.config as Record<string, unknown> | undefined}
                            onChanged={props.onChanged}
                          />
                        }
                      >
                        <OfficerEmotions
                          agentID={id}
                          name={() => agent()?.name}
                          config={() => agent()?.config as Record<string, unknown> | undefined}
                          onChanged={props.onChanged}
                        />
                      </Show>
                    </div>
                  )}
                </Show>
              </section>
              <section class="agent-settings-card" data-section="genome" data-settings-tab="genome">
                <Show when={activeTab() === "genome" ? props.agentID : undefined} keyed>
                  {(id) => <OfficerTrain agentID={id} name={() => agent()?.name} config={() => agent()?.config as Record<string, unknown> | undefined} model={() => { const bound = agent()?.model; return bound ? modelRef(bound) : undefined }} onChanged={props.onChanged} />}
                </Show>
              </section>
              <section class="agent-settings-card" data-section="diary" data-settings-tab="diary">
                <Show when={activeTab() === "diary" ? props.agentID : undefined} keyed>
                  {(id) => (
                    <OfficerDiary
                      agentID={id}
                      name={() => agent()?.name}
                      operator={operatorName}
                      config={() => agent()?.config as Record<string, unknown> | undefined}
                      onChanged={props.onChanged}
                    />
                  )}
                </Show>
              </section>
            </Show>

            <section class="agent-settings-card" data-section="voice" data-settings-tab="delivery">
              <Show when={activeTab() === "delivery" ? props.agentID : undefined} keyed>
                {(id) => (
                  <OfficerVoice
                    agentID={id}
                    config={() => agent()?.config as Record<string, unknown> | undefined}
                    onChanged={props.onChanged}
                  />
                )}
              </Show>
            </section>

            <section class="agent-settings-card" data-section="visual-delivery" data-settings-tab="delivery">
              <Show when={activeTab() === "delivery" ? props.agentID : undefined} keyed>
                {(id) => (
                  <OfficerVisualDelivery
                    agentID={id}
                    name={() => agent()?.name}
                    config={() => agent()?.config as Record<string, unknown> | undefined}
                    onChanged={props.onChanged}
                  />
                )}
              </Show>
            </section>

            <section class="agent-settings-card" data-section="emotion-words" data-settings-tab="delivery">
              <Show when={activeTab() === "delivery" ? props.agentID : undefined} keyed>
                {(id) => (
                  <OfficerEmotionWords
                    agentID={id}
                    config={() => agent()?.config as Record<string, unknown> | undefined}
                    onChanged={props.onChanged}
                  />
                )}
              </Show>
            </section>

            <section class="agent-settings-card" data-section="emoji-delivery" data-settings-tab="delivery">
              <Show when={activeTab() === "delivery" ? props.agentID : undefined} keyed>
                {(id) => (
                  <OfficerEmojiDelivery
                    agentID={id}
                    config={() => agent()?.config as Record<string, unknown> | undefined}
                    onChanged={props.onChanged}
                  />
                )}
              </Show>
            </section>

            <section class="agent-settings-card" data-section="touch-delivery" data-settings-tab="delivery">
              <Show when={activeTab() === "delivery" ? props.agentID : undefined} keyed>
                {(id) => (
                  <OfficerTouchDelivery
                    agentID={id}
                    config={() => agent()?.config as Record<string, unknown> | undefined}
                    onChanged={props.onChanged}
                  />
                )}
              </Show>
            </section>


            <Show when={postureValue() === "agent"}>
              <section class="agent-settings-card" data-settings-tab="work">
                <h3 class="text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted">
                  {language.t("agentConfig.folder")}
                </h3>
                {/* 🔴 The colleague's PROJECT, and it lives here rather than in the prompt area (owner,
                2026-08-21). Asking which folder a chat runs in made "where does this work happen" a
                per-conversation question and left a named officer with no project of its own; under the
                roster it is part of the job — you assign the bookkeeper to the books once. */}
                <div class="mt-2 flex items-center gap-2">
                  {/* 🔴 NOVA HAS NO PROJECT FOLDER, by construction (`AgentV2.PROTECTED_NEVER`), and the
                      owner named it as one of exactly three things the user cannot do to the governing
                      agent. Said plainly rather than shown as a disabled picker: a greyed control
                      invites the user to wonder what would unlock it, and the answer is "nothing". */}
                  <Show
                    when={!governing()}
                    fallback={
                      <span class="flex min-w-0 flex-1 items-center gap-1.5 rounded-md bg-v2-background-bg-layer-02 px-2 py-1.5 text-xs text-v2-text-text-faint">
                        <Icon name="folder" class="size-3.5 shrink-0" />
                        <span class="truncate">{language.t("agentConfig.folderGoverning")}</span>
                      </span>
                    }
                  >
                    <button
                      type="button"
                      class="flex min-w-0 flex-1 items-center gap-1.5 rounded-md bg-v2-background-bg-layer-03 px-2 py-1.5 text-left text-xs disabled:opacity-40"
                      onClick={() => pickFolder()}
                    >
                      <Icon name="folder" class="size-3.5 shrink-0" />
                      <span class="truncate">{folderLabel()}</span>
                    </button>
                    <Show when={directoryValue() !== undefined}>
                      {/* Back to its own workspace — the one way out of a project, and it is a change like any
                      other: the colleague is told (`AgentReassignment`). */}
                      <button
                        type="button"
                        class="shrink-0 rounded-md px-2 py-1.5 text-xs text-v2-text-text-faint hover:bg-v2-background-bg-layer-03"
                        onClick={() => setDirectory("")}
                      >
                        {language.t("agentConfig.folderOwn")}
                      </button>
                    </Show>
                  </Show>
                </div>
                {/* 🔴 BOTH FOLDERS, and this is the half the user could not see (owner, 2026-08-22: *"please
                ensure user can browse the agent's Scratch folder"*). A colleague keeps its own workspace
                even when assigned to a project — `Access` lets it work there and its prompt
                names it — so the notes, drafts and probe scripts it writes there were real files nobody
                had a way to open.

                ⚠️ Rendered whether or not a project is assigned, because the workspace exists either
                way: when there is no project it IS the working folder, and when there is one it is the
                place the colleague keeps everything that is not the project's. Hiding it in the second
                case would hide exactly the files the user has no other route to. */}
                <Show when={workspacePath()}>
                  {(path) => (
                    <a
                      data-action="browse-workspace"
                      href={`/files?path=${encodeURIComponent(path())}`}
                      onClick={(event) => {
                        event.preventDefault()
                        navigate(`/files?path=${encodeURIComponent(path())}`)
                      }}
                      class="mt-2 inline-flex items-center gap-1.5 text-[11px] text-v2-text-text-faint underline hover:text-v2-text-text-base"
                    >
                      <Icon name="folder" class="size-3 shrink-0" />
                      {language.t("agentConfig.browseWorkspace", { name: name() })}
                    </a>
                  )}
                </Show>
              </section>
              <section class="agent-settings-card" data-section="access" data-settings-tab="work">
                <h3 class="text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted">
                  {language.t("agentConfig.fullAccess")}
                </h3>
                <div class="mt-2">
                  <SettingsListV2>
                    <SettingsRowV2
                      title={language.t("agentConfig.fullAccessLabel", { name: name() })}
                      description={language.t("agentConfig.fullAccessBrief")}
                      info={language.t("agentConfig.fullAccessHelp", { name: name() })}
                    >
                      <SwitchToggle
                        data-field="full-access"
                        aria-label={language.t("agentConfig.fullAccess")}
                        checked={fullAccessValue()}
                        onChange={(checked) => setFullAccess(checked)}
                      />
                    </SettingsRowV2>
                  </SettingsListV2>
                </div>
              </section>
            </Show>

            <Show when={owner() || postureValue() === "agent"}>
              <section class="agent-settings-card" data-section="operator" data-settings-tab="work">
                <h3 class="text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted">
                  {language.t("agentConfig.operator")}
                </h3>
                <div class="mt-2">
                  <SettingsListV2>
                    <SettingsRowV2
                      title={language.t("agentConfig.operator.make")}
                      description={
                        isOperator()
                          ? language.t("agentConfig.operator.is", { name: name() })
                          : language.t("agentConfig.operator.brief", { name: name() })
                      }
                      info={language.t("agentConfig.operator.help", { name: name() })}
                    >
                      <SwitchToggle
                        data-field="operator"
                        aria-label={language.t("agentConfig.operator.make")}
                        checked={isOperator()}
                        disabled={operatorAgent() === undefined || (owner() && isOperator())}
                        onChange={(checked) => void handOperator(checked ? props.agentID : "owner")}
                      />
                    </SettingsRowV2>
                  </SettingsListV2>
                </div>
              </section>
            </Show>

            <section class="agent-settings-card" data-section="work" data-settings-tab="work">
              <h3 class="text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted">
                {language.t("agentConfig.work")}
              </h3>
              <div class="mt-2 flex flex-col gap-2">
                <div class="flex items-center justify-between gap-2 text-xs">
                  <span>{language.t("agentConfig.posture")}</span>
                  <SelectV2
                    appearance="inline"
                    aria-label={language.t("agentConfig.posture")}
                    options={MODE_CHOICES}
                    current={modeValue()}
                    disabled={owner()}
                    label={(value) =>
                      value === "interactive"
                        ? language.t("agentConfig.mode.interactive")
                        : value === "agent"
                          ? language.t("agentConfig.mode.agent")
                          : language.t(`prompt.posture.${value}.title`)
                    }
                    onSelect={(value) => {
                      if (!value) return
                      selectMode(value)
                    }}
                  />
                </div>
                <Show when={postureValue() !== "agent"}>
                  <p class="text-[11px] text-v2-text-text-faint">
                    {language.t(`prompt.posture.${postureValue()}.description`)}
                  </p>
                </Show>
                <RequiresLevel min="advanced">
                  <label class="mt-2 block text-xs text-v2-text-text-muted">
                    <span class="flex items-center gap-1.5">
                      {language.t("agentConfig.schedulerSlice")}
                      <SettingsExplainV2 label={language.t("agentConfig.schedulerSlice")}>
                        {language.t("agentConfig.schedulerSliceHelp")}
                      </SettingsExplainV2>
                    </span>
                    <span class="mt-1 block text-[11px] text-v2-text-text-faint">
                      {language.t("agentConfig.schedulerSliceBrief")}
                    </span>
                    <span class="mt-1 flex items-center gap-2">
                      <input
                        data-action="scheduler-slice"
                        aria-label={language.t("agentConfig.schedulerSlice")}
                        class="w-24 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-2 text-sm text-v2-text-text-base"
                        type="number"
                        min="1"
                        step="1"
                        value={schedulerSliceMinutesValue()}
                        placeholder={language.t("agentConfig.schedulerSliceDefault")}
                        onInput={(event) => setSchedulerSliceMinutes(event.currentTarget.value)}
                      />
                      <span>minutes</span>
                    </span>
                  </label>
                  <SettingsListV2>
                    <SettingsRowV2
                      title={language.t("agentConfig.noSubstitute")}
                      description={language.t("agentConfig.noSubstituteBrief")}
                      info={language.t("agentConfig.noSubstituteHelp")}
                    >
                      <SwitchToggle
                        data-action="no-substitute"
                        checked={noSubstituteValue()}
                        onChange={(checked) => setNoSubstitute(checked)}
                      />
                    </SettingsRowV2>
                  </SettingsListV2>
                </RequiresLevel>
                <Show when={modeValue() === "agent"}>
                  <label class="mt-4 block text-xs text-v2-text-text-muted">
                    Goal
                    <textarea
                      aria-label="Goal"
                      class="mt-1 min-h-24 w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-2 text-sm"
                      value={goalValue()}
                      onInput={(event) => setGoal(event.currentTarget.value)}
                      placeholder="What should this officer keep working toward?"
                    />
                  </label>

                  <label class="block text-xs text-v2-text-text-muted">
                    Live work heartbeat
                    <span class="mt-1 flex items-center gap-2">
                      <input
                        aria-label="Live work heartbeat in minutes"
                        class="w-24 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-2 text-sm text-v2-text-text-base"
                        type="number"
                        min="1"
                        step="1"
                        value={runtimeHeartbeatMinutesValue()}
                        onInput={(event) => setRuntimeHeartbeatMinutes(event.currentTarget.value)}
                      />
                      <span>minutes</span>
                    </span>
                  </label>
                  <SettingsListV2>
                    <SettingsRowV2
                      title={language.t("agentConfig.waitForInput")}
                      description={language.t("agentConfig.waitForInputBrief")}
                      info={language.t("agentConfig.waitForInputHelp")}
                    >
                      <SwitchToggle
                        data-field="wait-for-input"
                        checked={waitForInputValue()}
                        onChange={(checked) => setWaitForInput(checked)}
                      />
                    </SettingsRowV2>
                  </SettingsListV2>
                  <Show when={!waitForInputValue()}>
                    <div class="flex flex-col gap-1.5 text-xs text-v2-text-text-muted">
                      <span class="block text-[11px] text-v2-text-text-faint">
                        {language.t("agentConfig.waitReplyAs.noteBrief")}
                      </span>
                      <textarea
                        data-field="wait-reply"
                        aria-label={language.t("agentConfig.waitReply")}
                        class="min-h-16 w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-2 text-sm text-v2-text-text-base"
                        value={waitReplyValue()}
                        placeholder={language.t("agentConfig.waitReply.empty")}
                        onInput={(event) => setWaitReply(event.currentTarget.value)}
                      />
                    </div>
                  </Show>
                </Show>
                <Show when={postureValue() === "agent"}>
                  <div class="mt-2">
                    <SettingsListV2>
                      <SettingsRowV2
                        title={language.t("agentConfig.unansweredReminders")}
                        description={language.t("agentConfig.unansweredRemindersBrief")}
                      >
                        <SwitchToggle
                          data-field="unanswered-reminders"
                          checked={unansweredMessageNudgesValue()}
                          onChange={(checked) => setUnansweredMessageNudges(checked)}
                        />
                      </SettingsRowV2>
                      <SettingsRowV2
                        title={language.t("agentConfig.callsExit")}
                        description={language.t("agentConfig.callsExitBrief")}
                        info={language.t("agentConfig.callsExitHelp")}
                      >
                        <SwitchToggle
                          data-field="calls-exit"
                          checked={exitRemindersValue()}
                          onChange={(checked) => setExitReminders(checked)}
                        />
                      </SettingsRowV2>
                      <SettingsRowV2
                        title={language.t("agentConfig.teamCoordination")}
                        description={language.t("agentConfig.teamCoordinationBrief")}
                        info={language.t("agentConfig.teamCoordinationHelp")}
                      >
                        <SwitchToggle
                          data-field="team-coordination"
                          checked={teamCoordinationValue()}
                          onChange={(checked) => setTeamCoordination(checked)}
                        />
                      </SettingsRowV2>
                    </SettingsListV2>
                  </div>
                  <label class="block text-xs text-v2-text-text-muted">
                    Colleague message interval
                    <span class="mt-1 flex items-center gap-2">
                      <input
                        aria-label="Colleague message interval in minutes"
                        class="w-24 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-2 text-sm text-v2-text-text-base"
                        type="number"
                        min="1"
                        step="1"
                        value={colleagueMessageIntervalMinutesValue()}
                        onInput={(event) => setColleagueMessageIntervalMinutes(event.currentTarget.value)}
                      />
                      <span>minutes</span>
                    </span>
                    <span class="mt-1 block text-[11px] leading-relaxed text-v2-text-text-faint">
                      One message sent and one received per interval. Direct messages from a superior are exempt.
                    </span>
                  </label>
                </Show>

                <details class="mt-2 border-t border-v2-border-border-muted pt-3">
                  <summary class="cursor-pointer text-xs font-medium">Copy tuning</summary>
                  <div class="mt-2 flex items-center gap-2">
                    <SelectV2
                      aria-label="Prototype officer"
                      class="min-w-0 flex-1"
                      options={[
                        { key: "none", value: "", label: "Choose an officer…" },
                        ...copyCandidates().map((candidate) => ({
                          key: candidate.id,
                          value: candidate.id,
                          label: `${candidate.name?.trim() || displayName(candidate.id)} · ${candidate.title ?? language.t("agentConfig.noTitle")}`,
                        })),
                      ]}
                      current={
                        [
                          { key: "none", value: "", label: "Choose an officer…" },
                          ...copyCandidates().map((candidate) => ({
                            key: candidate.id,
                            value: candidate.id,
                            label: `${candidate.name?.trim() || displayName(candidate.id)} · ${candidate.title ?? language.t("agentConfig.noTitle")}`,
                          })),
                        ].find((option) => (option.value || undefined) === copySource()) ?? {
                          key: "none",
                          value: "",
                          label: "Choose an officer…",
                        }
                      }
                      value={(option) => option.key}
                      label={(option) => option.label}
                      onSelect={(option) => setCopySource(option && option.value !== "" ? option.value : undefined)}
                    />
                    <button
                      type="button"
                      data-action="agent-copy-tuning"
                      class="shrink-0 rounded-md bg-v2-background-bg-layer-03 px-2.5 py-1.5 text-xs font-medium disabled:opacity-40"
                      disabled={copySource() === undefined || saving() || busy() !== undefined}
                      onClick={() => void copyTuning()}
                    >
                      {busy() === "copy" ? "Copying…" : "Copy"}
                    </button>
                  </div>
                </details>
                <button
                  type="button"
                  class="self-start rounded-md px-1 py-1 text-xs text-v2-text-text-faint hover:text-v2-text-text-base disabled:opacity-40"
                  disabled={officerSessionID() === undefined || sdk() === undefined}
                  onClick={() => void exportOfficerPrompt()}
                >
                  {language.t("context.export.prompt")}
                </button>
              </div>
            </section>

            <section class="agent-settings-card" data-settings-tab="work" data-section="messengers">
              <Show when={activeTab() === "work" ? props.agentID : undefined} keyed>
                {(id) => <OfficerMessengers agentID={id} />}
              </Show>
              <div class="mt-4 rounded-xl border border-v2-border-border-muted bg-v2-background-bg-layer-02 p-3 sm:p-4">
                <AgentRemoteChat
                  agentID={props.agentID}
                  sessionID={officerSessionID}
                  ensureSession={ensureOfficerSession}
                />
              </div>
            </section>

            <section class="agent-settings-card" data-section="context" data-settings-tab="context">
              <Show when={activeTab() === "context" ? props.agentID : undefined} keyed>
                {(id) => (
                  <OfficerContext
                    agentID={id}
                    config={() => agent()?.config as Record<string, unknown> | undefined}
                    onChanged={props.onChanged}
                  />
                )}
              </Show>
            </section>

            <section class="agent-settings-card" data-section="quality" data-settings-tab="quality">
              <Show when={activeTab() === "quality" ? props.agentID : undefined} keyed>
                {(id) => (
                  <OfficerQuality
                    agentID={id}
                    config={() => agent()?.config as Record<string, unknown> | undefined}
                    directory={directoryValue}
                    onChanged={props.onChanged}
                  />
                )}
              </Show>
            </section>

            <section class="agent-settings-card" data-section="strict" data-settings-tab="quality">
              <h3 class="text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted">Strict harness</h3>
              <div class="mt-3">
                <SettingsListV2>
                  <SettingsRowV2
                    title={language.t("agentConfig.strict")}
                    description={language.t("agentConfig.strictBrief")}
                    info={language.t("agentConfig.strictHelp")}
                  >
                    <SwitchToggle data-field="strict" checked={strictValue()} onChange={(checked) => setStrict(checked)} />
                  </SettingsRowV2>
                </SettingsListV2>
              </div>
              <div class="mt-3 flex flex-col gap-2 border-t border-v2-border-border-muted pt-3">
                <label class="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    class="mt-0.5"
                    checked={strictVerificationValue()}
                    onChange={(event) => setStrictVerification(event.currentTarget.checked)}
                  />
                  <span>Verification gates</span>
                </label>
                <label class="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    class="mt-0.5"
                    checked={strictRecoveryValue()}
                    onChange={(event) => setStrictRecovery(event.currentTarget.checked)}
                  />
                  <span>Recovery and keep-best</span>
                </label>
                <label class="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    class="mt-0.5"
                    checked={strictEditingAidsValue()}
                    onChange={(event) => setStrictEditingAids(event.currentTarget.checked)}
                  />
                  <span>Editing aids</span>
                </label>
                <label class="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    class="mt-0.5"
                    checked={strictBudgetSteeringValue()}
                    onChange={(event) => setStrictBudgetSteering(event.currentTarget.checked)}
                  />
                  <span>Time-budget steering</span>
                </label>
              </div>
              <div class="mt-3 grid gap-3 border-t border-v2-border-border-muted pt-3 sm:grid-cols-2">
                <label class="block text-xs text-v2-text-text-muted">
                  Parallel attempts (race)
                  <input
                    aria-label="Parallel attempts"
                    class="mt-1 w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1.5 text-sm"
                    type="number"
                    min="1"
                    max="8"
                    step="1"
                    value={strictAttemptsValue()}
                    placeholder="1"
                    onInput={(event) => setStrictAttempts(event.currentTarget.value)}
                  />
                </label>
                <label class="block text-xs text-v2-text-text-muted">
                  Time budget (minutes)
                  <input
                    aria-label="Strict time budget in minutes"
                    class="mt-1 w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1.5 text-sm"
                    type="number"
                    min="1"
                    max="480"
                    step="1"
                    value={strictWallMinutesValue()}
                    placeholder="45"
                    onInput={(event) => setStrictWallMinutes(event.currentTarget.value)}
                  />
                </label>
                <label class="block text-xs text-v2-text-text-muted">
                  Execution budget (tokens)
                  <input
                    aria-label="Strict execution budget in tokens"
                    class="mt-1 w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1.5 text-sm"
                    type="text"
                    spellcheck={false}
                    value={strictExecutionTokensValue()}
                    placeholder="24K"
                    onInput={(event) => setStrictExecutionTokens(event.currentTarget.value)}
                  />
                </label>
                <label class="block text-xs text-v2-text-text-muted">
                  Reasoning budget (tokens)
                  <input
                    aria-label="Strict reasoning budget in tokens"
                    class="mt-1 w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1.5 text-sm"
                    type="text"
                    spellcheck={false}
                    value={strictReasoningTokensValue()}
                    placeholder="0"
                    onInput={(event) => setStrictReasoningTokens(event.currentTarget.value)}
                  />
                </label>
              </div>
              <div class="mt-3 border-t border-v2-border-border-muted pt-3">
                <button
                  type="button"
                  data-action="agent-reset-strict"
                  class="rounded-md px-2 py-1.5 text-xs text-v2-text-text-faint hover:bg-v2-background-bg-layer-03"
                  onClick={() => void resetStrict()}
                >
                  {language.t("agentConfig.resetTab.action")}
                </button>
              </div>
            </section>

            <section class="agent-settings-card" data-section="affective" data-settings-tab="mind">
              <h3 class="text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted">Affective</h3>
              <div class="mt-3">
                <SettingsListV2>
                  <SettingsRowV2
                    title={language.t("prompt.features.affective.title")}
                    description={language.t("agentConfig.affectiveBrief")}
                    info={language.t("agentConfig.affectiveHelp")}
                  >
                    <SwitchToggle
                      data-field="affective"
                      checked={affectiveValue()}
                      onChange={(checked) => setAffective(checked)}
                    />
                  </SettingsRowV2>
                </SettingsListV2>
              </div>
              <div class="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-v2-border-border-muted pt-3 text-xs">
                <span class="min-w-0" title="The temperature of a neutral state. Emotions move it up or down from here, between 0.2 and 1.2.">
                  Calm temperature
                </span>
                <PresetFieldV2
                  field="temperature"
                  value={affTemperatureValue}
                  onValue={(next) => setAffTemperature(next)}
                  ariaLabel="Calm temperature"
                />
              </div>
              <div class="mt-3 border-t border-v2-border-border-muted pt-3">
                <button
                  type="button"
                  data-action="agent-reset-affective"
                  class="rounded-md px-2 py-1.5 text-xs text-v2-text-text-faint hover:bg-v2-background-bg-layer-03"
                  onClick={() => void resetAffective()}
                >
                  {language.t("agentConfig.resetTab.action")}
                </button>
              </div>
            </section>

            <section class="agent-settings-card" data-section="stuck" data-settings-tab="mind">
              <h3 class="text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted">Stuck rescue</h3>
              <label class="mt-3 block text-xs text-v2-text-text-muted">
                <span class="flex items-center gap-1.5">
                  {language.t("agentConfig.stuckThreshold")}
                  <SettingsExplainV2 label={language.t("agentConfig.stuckThreshold")}>
                    {language.t("agentConfig.stuckThresholdHelp")}
                  </SettingsExplainV2>
                </span>
                <span class="mt-1 block text-[11px] text-v2-text-text-faint">
                  {language.t("agentConfig.stuckThresholdBrief")}
                </span>
                <input
                  aria-label="Stuck compaction threshold"
                  class="mt-1 w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1.5 text-sm"
                  type="number"
                  min="1"
                  step="1"
                  value={stuckThresholdValue()}
                  placeholder="10"
                  onInput={(event) => setStuckThreshold(event.currentTarget.value)}
                />
              </label>
            </section>

            <section class="agent-settings-card" data-settings-tab="capabilities" data-section="capabilities">
              <h3 class="text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted">Capabilities</h3>
              <label class="mt-3 block text-xs text-v2-text-text-muted" for="agent-tool-timeout">
                {language.t("agentConfig.maxToolTimeout")}
              </label>
              <input
                id="agent-tool-timeout"
                aria-label={language.t("agentConfig.maxToolTimeout")}
                class="mt-1 w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1.5 text-sm"
                type="number"
                min="1"
                step="1"
                value={maxToolTimeoutMinutesValue()}
                placeholder={language.t("agentConfig.maxToolTimeoutDefault")}
                onInput={(event) => setMaxToolTimeoutMinutes(event.currentTarget.value)}
              />
              <p class="mt-1 text-[11px] text-v2-text-text-faint">Child sessions inherit this limit.</p>
              <label class="flex items-start gap-2 text-xs">
                <input
                  type="checkbox"
                  class="mt-0.5"
                  checked={surgicalEditsValue()}
                  onChange={(event) => setSurgicalEdits(event.currentTarget.checked)}
                />
                <span>
                  <span class="block">Edits instead of overwriting</span>
                  <span class="mt-1 block text-[11px] leading-relaxed text-v2-text-text-faint">
                    Reject overwriting files and nudge the agent toward small, targeted edits.
                  </span>
                </span>
              </label>
              <Show when={agent() !== undefined && isColleague(agent()!)}>
                <label class="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    class="mt-0.5"
                    checked={computerUseValue()}
                    onChange={(event) => setComputerUse(event.currentTarget.checked)}
                  />
                  <span>{language.t("agentConfig.computerUse")}</span>
                </label>
              </Show>
            </section>

            <section class="agent-settings-card" data-section="tools" data-settings-tab="capabilities">
              <h3 class="text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted">Tools</h3>
              <div class="mt-2 flex flex-col gap-1.5">
                <For each={Object.entries(officerTools())}>
                  {([tool, enabled]) => (
                    <div class="flex items-center justify-between gap-2 text-xs">
                      <span class="min-w-0 truncate font-mono">{tool}</span>
                      <span class="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          data-action={enabled ? "agent-tool-restore" : "agent-tool-deny"}
                          class={`rounded-md px-2 py-1 text-[11px] ${enabled ? "bg-v2-background-bg-layer-03" : "text-v2-text-text-faint hover:bg-v2-background-bg-layer-02"}`}
                          aria-label={enabled ? `Deny ${tool} for this officer` : `Restore ${tool} for this officer`}
                          onClick={() => setHorizonTool(tool, !enabled)}
                        >
                          {enabled ? "Allowed" : "Denied"}
                        </button>
                        <button
                          type="button"
                          data-action="agent-tool-forget"
                          class="rounded-md px-2 py-1 text-[11px] text-v2-text-text-faint hover:bg-v2-background-bg-layer-02"
                          aria-label={`Use default routing for ${tool}`}
                          onClick={() => setHorizonTool(tool, undefined)}
                        >
                          Default
                        </button>
                      </span>
                    </div>
                  )}
                </For>
                <Show when={Object.keys(officerTools()).length === 0}>
                  <p class="text-[11px] text-v2-text-text-faint">No tool overrides.</p>
                </Show>
              </div>
              <Show when={horizonSuggestions().length > 0}>
                <div class="mt-2 flex flex-wrap gap-1">
                  <For each={horizonSuggestions()}>
                    {(tool) => (
                      <button
                        type="button"
                        class="rounded-md bg-v2-background-bg-layer-03 px-2 py-1 text-[11px] hover:bg-v2-background-bg-layer-02"
                        aria-label={`Deny ${tool} for this officer`}
                        onClick={() => setHorizonTool(tool, false)}
                      >
                        − {tool}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <div class="mt-2 flex items-center gap-2">
                <TextInputV2
                  class="min-w-0 flex-1"
                  value={horizonAdd()}
                  placeholder="Another tool name…"
                  spellcheck={false}
                  autocorrect="off"
                  autocomplete="off"
                  autocapitalize="off"
                  onInput={(event) => setHorizonAdd(event.currentTarget.value)}
                  aria-label="Deny another tool by name"
                />
                <button
                  type="button"
                  data-action="agent-tool-add"
                  class="shrink-0 rounded-md bg-v2-background-bg-layer-03 px-2.5 py-1.5 text-xs disabled:opacity-40"
                  disabled={horizonAdd().trim() === ""}
                  onClick={() => {
                    const name = horizonAdd().trim()
                    if (name) setHorizonTool(name, false)
                    setHorizonAdd("")
                  }}
                >
                  Deny
                </button>
              </div>
              <OfficerRecipes agentID={props.agentID} recipes={officerRecipes} />
            </section>

            <section class="agent-settings-card" data-settings-tab="nudges" data-section="nudges">
              <SettingsNudgesV2 fixedAgentID={props.agentID} />
            </section>

            <Show when={activeTab() === "schedule" && postureValue() === "agent" ? props.agentID : undefined} keyed>
              {(id) => (
                <section class="agent-settings-card" data-settings-tab="schedule" data-section="schedule">
                  <SettingsScheduleV2 agentID={id} />
                </section>
              )}
            </Show>

            <Show when={postureValue() === "agent"}>
              <section class="agent-settings-card" data-settings-tab="work" data-section="scratch-horizon">
                <div class="mb-3">
                  <SettingsListV2>
                    <SettingsRowV2
                      title={language.t("agentConfig.scratchCleanup")}
                      description={language.t("agentConfig.scratchCleanupBrief")}
                      info={language.t("agentConfig.scratchCleanupHelp")}
                    >
                      <SwitchToggle
                        data-field="scratch-cleanup"
                        checked={scratchCleanupValue()}
                        onChange={(checked) => setScratchCleanup(checked)}
                      />
                    </SettingsRowV2>
                  </SettingsListV2>
                </div>
                <Show when={scratchCleanupValue()}>
                <label class="flex items-center justify-between gap-3 text-xs">
                  <span class="flex items-center gap-1.5">
                    {language.t("agentConfig.horizonLength")}
                    <SettingsExplainV2 label={language.t("agentConfig.horizonLength")}>
                      {language.t("agentConfig.horizonHelp")}
                    </SettingsExplainV2>
                  </span>
                  <span class="flex items-center gap-2">
                    <input
                      type="number"
                      min="1"
                      step="1"
                      class="w-20 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1 text-v2-text-text-base"
                      aria-label={language.t("agentConfig.horizonLength")}
                      value={horizonDaysValue()}
                      onInput={(event) => setHorizonDays(event.currentTarget.value)}
                    />
                    {language.t("agentConfig.horizonDays")}
                  </span>
                </label>
                <p class="mt-2 text-[11px] text-v2-text-text-faint">{language.t("agentConfig.horizonBrief")}</p>
                </Show>
              </section>
            </Show>

          </div>
        </KobalteTabs.Content>
      </KobalteTabs>
    </div>
  )
}