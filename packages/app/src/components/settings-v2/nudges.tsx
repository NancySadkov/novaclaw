import { AnnouncedTool } from "@novaclaw/core/announced-tool"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { TextareaV2 } from "@novaclaw/ui/v2/textarea-v2"
import { CATEGORIES, type ConfigNudge } from "@novaclaw/core/config/nudge"
import { NudgeDefinition } from "@novaclaw/core/nudge-definition"
import { For, Show, createMemo, createSignal, type Component } from "solid-js"
import { unwrap } from "solid-js/store"
import { useLanguage, type TranslationKey } from "@/context/language"
import { useServerSync } from "@/context/server-sync"
import { useGlobal } from "@/context/global"
import { useServer } from "@/context/server"
import { useConfirm } from "@/components/dialog-confirm"
import { reportedWrite } from "@/utils/config-write"
import { showToast } from "@/utils/toast"
import { SettingsNumberFieldV2 } from "./parts/number-field"
import { SettingsExplainV2 } from "./explain"
import { planNudgeSave, type Refusal } from "./nudges-draft"

type HookType = ConfigNudge.Hook["type"]

type PropKey =
  | "wake"
  | "spammable"
  | "minSubordinates"
  | "requireNoSubordinates"
  | "tokenRate"
  | "requireTmpFolder"
  | "clearChat"
  | "forceCompaction"
  | "compactingBreak"
  | "stuckDetected"
  | "stopOfficer"
  | "sleepSeconds"
  | "cooldownSeconds"

const PROP_DEFS: ReadonlyArray<{ key: PropKey; title: TranslationKey; description: TranslationKey }> = [
  { key: "wake", title: "settings.nudges.field.wake", description: "settings.nudges.wake.description" },
  { key: "spammable", title: "settings.nudges.field.spammable", description: "settings.nudges.spammable.description" },
  {
    key: "minSubordinates",
    title: "settings.nudges.field.minSubordinates",
    description: "settings.nudges.minSubordinates.description",
  },
  {
    key: "requireNoSubordinates",
    title: "settings.nudges.field.requireNoSubordinates",
    description: "settings.nudges.requireNoSubordinates.description",
  },
  { key: "tokenRate", title: "settings.nudges.field.tokenRate", description: "settings.nudges.tokenRate.description" },
  {
    key: "requireTmpFolder",
    title: "settings.nudges.field.requireTmpFolder",
    description: "settings.nudges.requireTmpFolder.description",
  },
  { key: "clearChat", title: "settings.nudges.field.clearChat", description: "settings.nudges.clearChat.description" },
  {
    key: "forceCompaction",
    title: "settings.nudges.field.forceCompaction",
    description: "settings.nudges.forceCompaction.description",
  },
  {
    key: "compactingBreak",
    title: "settings.nudges.field.compactingBreak",
    description: "settings.nudges.compactingBreak.description",
  },
  {
    key: "stuckDetected",
    title: "settings.nudges.field.stuckDetected",
    description: "settings.nudges.stuckDetected.description",
  },
  {
    key: "stopOfficer",
    title: "settings.nudges.field.stopOfficer",
    description: "settings.nudges.stopOfficer.description",
  },
  {
    key: "sleepSeconds",
    title: "settings.nudges.field.sleepSeconds",
    description: "settings.nudges.sleepSeconds.description",
  },
  {
    key: "cooldownSeconds",
    title: "settings.nudges.field.cooldownSeconds",
    description: "settings.nudges.cooldownSeconds.description",
  },
]

const initialProps = (item: ConfigNudge.Info): PropKey[] =>
  (PROP_DEFS.filter((def) => {
    switch (def.key) {
      case "wake":
      case "spammable":
      case "requireNoSubordinates":
      case "requireTmpFolder":
      case "clearChat":
      case "forceCompaction":
      case "compactingBreak":
      case "stuckDetected":
      case "stopOfficer":
        return item[def.key] === true
      case "minSubordinates":
      case "sleepSeconds":
      case "cooldownSeconds":
      case "tokenRate":
        return item[def.key] !== undefined
    }
  }) as ReadonlyArray<{ key: PropKey }>).map((def) => def.key)

const CORE_TOOLS = ["read", "grep", "glob", "write", "edit", "apply_patch", "bash", "task", "webfetch"] as const

const REFUSAL_KEY: Record<Refusal, TranslationKey> = {
  name: "settings.nudges.error.name",
  text: "settings.nudges.error.text",
  pattern: "settings.nudges.error.pattern",
  hook: "settings.nudges.error.hook",
  duplicate: "settings.nudges.error.duplicate",
}

const HOOK_KEY: Record<HookType, TranslationKey> = {
  "text-match": "settings.nudges.hook.text-match",
  "write-match": "settings.nudges.hook.write-match",
  "tool-call": "settings.nudges.hook.tool-call",
  "shell-command": "settings.nudges.hook.shell-command",
  "mcp-call": "settings.nudges.hook.mcp-call",
  "file-read": "settings.nudges.hook.file-read",
  "file-write": "settings.nudges.hook.file-write",
  javascript: "settings.nudges.hook.javascript",
  "after-compaction": "settings.nudges.hook.after-compaction",
  "resource-pressure": "settings.nudges.hook.resource-pressure",
  "time-of-day": "settings.nudges.hook.time-of-day",
  "new-day": "settings.nudges.hook.new-day",
  interval: "settings.nudges.hook.interval",
  script: "settings.nudges.hook.script",
  "repeated-tool": "settings.nudges.hook.repeated-tool",
  stuck: "settings.nudges.hook.stuck",
  "session-restarted": "settings.nudges.hook.session-restarted",
  "scratch-cleanup": "settings.nudges.hook.scratch-cleanup",
  "working-folder": "settings.nudges.hook.working-folder",
  "empty-turn": "settings.nudges.hook.empty-turn",
  "announced-tool": "settings.nudges.hook.announced-tool",
  "model-substituted": "settings.nudges.hook.model-substituted",
  "model-fit": "settings.nudges.hook.model-fit",
  "quality-unprovisioned": "settings.nudges.hook.quality-unprovisioned",
  "textual-call": "settings.nudges.hook.textual-call",
  "goal-drive": "settings.nudges.hook.goal-drive",
  "carry-on": "settings.nudges.hook.carry-on",
  "cut-reply": "settings.nudges.hook.cut-reply",
  "unfinished-shell": "settings.nudges.hook.unfinished-shell",
  "quality-failed": "settings.nudges.hook.quality-failed",
  "finish-audit": "settings.nudges.hook.finish-audit",
  "step-tokens": "settings.nudges.hook.step-tokens",
  "markdown-budget": "settings.nudges.hook.markdown-budget",
  ask: "settings.nudges.hook.ask",
  prompt: "settings.nudges.hook.prompt",
  introspection: "settings.nudges.hook.introspection",
}

const RESOURCE_KEY = {
  either: "settings.nudges.resource.either",
  warning: "settings.nudges.resource.warning",
  floor: "settings.nudges.resource.floor",
} satisfies Record<"either" | "warning" | "floor", TranslationKey>

type CreatableHook = Exclude<HookType, "introspection" | "carry-on">

const hookFor = (type: CreatableHook): ConfigNudge.Hook => {
  switch (type) {
    case "text-match":
      return { type, pattern: "" }
    case "write-match":
      return { type, pattern: "" }
    case "tool-call":
      return { type, tool: "", phase: "after" }
    case "shell-command":
      return { type, pattern: "", phase: "after" }
    case "mcp-call":
      return { type, server: "" }
    case "file-read":
      return { type, extension: "ts" }
    case "file-write":
      return { type, extension: "ts" }
    case "javascript":
      return { type, code: "" }
    case "after-compaction":
      return { type }
    case "resource-pressure":
      return { type, level: "either" }
    case "time-of-day":
      return { type, after: "18:00", before: "06:00" }
    case "new-day":
      return { type }
    case "interval":
      return { type, minutes: 60 }
    case "script":
      return { type, command: "" }
    case "repeated-tool":
      return { type, tool: "", count: 3, kind: "identical" }
    case "stuck":
      return { type }
    case "session-restarted":
      return { type }
    case "scratch-cleanup":
      return { type }
    case "working-folder":
      return { type }
    case "empty-turn":
      return { type, count: 1 }
    case "announced-tool":
      return { type, phrases: [...AnnouncedTool.DEFAULT_PHRASES] }
    case "model-substituted":
    case "model-fit":
    case "quality-unprovisioned":
    case "textual-call":
    case "goal-drive":
    case "cut-reply":
    case "unfinished-shell":
    case "finish-audit":
    case "quality-failed":
      return { type }
    case "step-tokens":
      return { type, channel: "answer", tokens: 4_000 }
    case "markdown-budget":
      return { type, count: 20 }
    case "ask":
      return { type, question: "" }
    case "prompt":
      return { type, request: "" }
  }
}

const CATEGORY_KEY = {
  drive: "settings.nudges.category.drive",
  recovery: "settings.nudges.category.recovery",
  guard: "settings.nudges.category.guard",
  notice: "settings.nudges.category.notice",
  team: "settings.nudges.category.team",
  custom: "settings.nudges.category.custom",
} satisfies Record<ConfigNudge.Category, TranslationKey>

const CATEGORY_ABOUT_KEY = {
  drive: "settings.nudges.category.drive.about",
  recovery: "settings.nudges.category.recovery.about",
  guard: "settings.nudges.category.guard.about",
  notice: "settings.nudges.category.notice.about",
  team: "settings.nudges.category.team.about",
  custom: "settings.nudges.category.custom.about",
} satisfies Record<ConfigNudge.Category, TranslationKey>

const blank = (category: ConfigNudge.Category = "custom"): ConfigNudge.Info => ({
  id: `user-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  name: "",
  category,
  enabled: true,
  hook: hookFor("text-match"),
  text: "",
})

const NudgeFieldHelp: Component<{ label: string; summary: string; detail: string }> = (props) => (
  <p class="settings-v2-field-description">
    {props.summary} <SettingsExplainV2 label={props.label}>{props.detail}</SettingsExplainV2>
  </p>
)

export const SettingsNudgesV2: Component<{ fixedAgentID: string }> = (props) => {
  const language = useLanguage()
  const sync = useServerSync()
  const global = useGlobal()
  const server = useServer()
  const confirm = useConfirm()
  const scope = () => props.fixedAgentID
  const connection = () => server.current ?? global.servers.list()[0]
  const agentRows = createMemo(() => {
    const current = connection()
    return current ? (global.ensureServerCtx(current).agents.list() ?? []) : []
  })
  const selectedAgent = () => agentRows().find((agent) => agent.id === scope())
  const selectedAgentConfig = () => sync().data.config?.agents?.[scope()] ?? selectedAgent()?.config
  const nudges = () => [...((selectedAgentConfig()?.nudges as ConfigNudge.Info[] | undefined) ?? [])]
  const [category, setCategory] = createSignal<ConfigNudge.Category>("drive")
  const countIn = (value: ConfigNudge.Category) =>
    nudges().filter((nudge) => NudgeDefinition.categoryOf(nudge) === value).length
  const visibleNudges = () =>
    nudges().filter(
      (nudge) => NudgeDefinition.categoryOf(nudge) === category() && (showDefaults() || nudge.default !== true),
    )
  const categoryOptions = createMemo(() =>
    CATEGORIES.map((value) => ({ value, label: language.t(CATEGORY_KEY[value]) })),
  )
  const toolChoices = createMemo(() => {
    return [...new Set([...CORE_TOOLS])].sort((left, right) => left.localeCompare(right))
  })
  const mcpChoices = createMemo(() => {
    const configured = sync().data.config?.mcp ?? {}
    return Object.keys(configured).sort((left, right) => left.localeCompare(right))
  })

  const [editingID, setEditingID] = createSignal<string | undefined>()
  const [draft, setDraft] = createSignal<ConfigNudge.Info>(blank())
  const [visibleProps, setVisibleProps] = createSignal<PropKey[]>([])
  const [propToAdd, setPropToAdd] = createSignal<PropKey | undefined>()
  const [error, setError] = createSignal<string>()
  const [showDefaults, setShowDefaults] = createSignal(true)
  let editor: HTMLDivElement | undefined

  const hookOptions = createMemo(() =>
    (
      [
        "text-match",
        "write-match",
        "tool-call",
        "shell-command",
        "mcp-call",
        "file-read",
        "file-write",
        "javascript",
        "after-compaction",
        "resource-pressure",
        "time-of-day",
        "new-day",
        "interval",
        "script",
        "repeated-tool",
        "session-restarted",
        "scratch-cleanup",
        "working-folder",
        "empty-turn",
        "announced-tool",
        "textual-call",
        "goal-drive",
        "cut-reply",
        "unfinished-shell",
        "finish-audit",
        "quality-failed",
        "model-substituted",
        "model-fit",
        "quality-unprovisioned",
        "step-tokens",
        "markdown-budget",
        "ask",
        "prompt",
      ] as const
    ).map((value) => ({ value, label: language.t(HOOK_KEY[value]) })),
  )

  const persist = (next: readonly ConfigNudge.Info[]) =>
    reportedWrite(
      () => sync().updateConfig({ agents: { [scope()]: { nudges: [...next] } } } as never),
      (description) => showToast({ variant: "error", title: language.t("settings.nudges.toast.failed"), description }),
    )

  const open = (item?: ConfigNudge.Info) => {
    const value = item
      ? { ...structuredClone(unwrap(item)), category: NudgeDefinition.categoryOf(item) }
      : blank(category())
    setDraft(value)
    setVisibleProps(initialProps(value))
    setPropToAdd(undefined)
    setEditingID(item?.id ?? "")
    setError(undefined)
    queueMicrotask(() => editor?.scrollIntoView?.({ block: "start" }))
  }

  const save = async () => {
    const result = planNudgeSave({ nudges: nudges(), editingID: editingID() || undefined, draft: draft() })
    if (!result.ok) return setError(language.t(REFUSAL_KEY[result.reason]))
    const written = await persist(result.next)
    if (!written.ok) return setError(written.error)
    setEditingID(undefined)
  }

  const remove = async (item: ConfigNudge.Info) => {
    if (
      !(await confirm({
        title: language.t("settings.nudges.confirm.title"),
        description: language.t("settings.nudges.confirm.description", { name: item.name }),
        confirmLabel: language.t("common.delete"),
        destructive: true,
      }))
    )
      return
    await persist(nudges().filter((entry) => entry.id !== item.id))
  }

  const patchHook = (patch: Record<string, string>) =>
    setDraft((item) => ({ ...item, hook: { ...item.hook, ...patch } as ConfigNudge.Hook }))
  const phrasesOf = () => (draft().hook as { phrases?: readonly string[] }).phrases ?? AnnouncedTool.DEFAULT_PHRASES
  const setPhrases = (text: string) =>
    setDraft((item) => ({ ...item, hook: { ...item.hook, phrases: text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "") } as ConfigNudge.Hook }))
  const remainingProps = () => PROP_DEFS.filter((def) => !visibleProps().includes(def.key))
  const addProp = () => {
    const key = propToAdd()
    if (!key || visibleProps().includes(key)) return
    setVisibleProps((list) => [...list, key])
    setPropToAdd(undefined)
    switch (key) {
      case "wake":
      case "spammable":
      case "requireNoSubordinates":
      case "requireTmpFolder":
      case "clearChat":
      case "forceCompaction":
      case "compactingBreak":
      case "stuckDetected":
      case "stopOfficer":
        setDraft((item) => ({ ...item, [key]: true }))
        break
      case "minSubordinates":
        setDraft((item) => ({ ...item, minSubordinates: item.minSubordinates ?? 1 }))
        break
      case "sleepSeconds":
        setDraft((item) => ({ ...item, sleepSeconds: item.sleepSeconds ?? 60 }))
        break
      case "cooldownSeconds":
        setDraft((item) => ({ ...item, cooldownSeconds: item.cooldownSeconds ?? 600 }))
        break
      case "tokenRate":
        setDraft((item) => ({
          ...item,
          tokenRate: item.tokenRate ?? { tokens: 5_000, windowSeconds: 3_600 },
        }))
        break
    }
  }
  const removeProp = (key: PropKey) => {
    setVisibleProps((list) => list.filter((entry) => entry !== key))
    if (propToAdd() === key) setPropToAdd(undefined)
    setDraft((item) => ({ ...item, [key]: undefined }))
  }
  return (
    <div class="nudge-surface">
      <div class="nudge-heading">
        <div>
          <h2>{language.t("settings.nudges.title")}</h2>
          <p>{language.t("settings.nudges.description")}</p>
        </div>
        <Show when={editingID() === undefined}>
          <ButtonV2 variant="gold" onClick={() => open()}>
            {language.t("settings.nudges.add")}
          </ButtonV2>
        </Show>
      </div>
      <div class="settings-v2-tab-body">
        <Show when={editingID() === undefined}>
          <div class="settings-v2-section">
            <Show when={nudges().length === 0}>
              <p class="schedule-empty">This officer has no nudges yet. Add one to guide it at a useful moment.</p>
            </Show>
            <div class="nudge-tabs" role="tablist" aria-label={language.t("settings.nudges.categories")}>
              <For each={CATEGORIES}>
                {(value) => (
                  <button
                    type="button"
                    role="tab"
                    data-category={value}
                    aria-selected={category() === value}
                    data-active={category() === value ? "" : undefined}
                    onClick={() => setCategory(value)}
                  >
                    <span>{language.t(CATEGORY_KEY[value])}</span>
                    <span class="nudge-tab-count">{countIn(value)}</span>
                  </button>
                )}
              </For>
            </div>
            <p class="nudge-tab-about">{language.t(CATEGORY_ABOUT_KEY[category()])}</p>
            <Show when={visibleNudges().length === 0 && nudges().length > 0}>
              <p class="schedule-empty">{language.t("settings.nudges.category.empty")}</p>
            </Show>
            <Show when={nudges().some((n) => n.default === true)}>
              <div class="nudge-filter-row">
                <label>
                  <input
                    type="checkbox"
                    checked={showDefaults()}
                    onChange={(event) => setShowDefaults(event.currentTarget.checked)}
                  />
                  <span>{language.t("settings.nudges.showDefaults")}</span>
                </label>
              </div>
            </Show>
            <div class="nudge-cards">
              <For each={visibleNudges()}>
                {(item) => (
                  <article class="nudge-card" data-disabled={item.enabled === false}>
                    {/* Compact row: name, actions and the toggle share one line. The body, the hook
                        selection and its parameters, and the delivery mode are detail a person reads
                        in Edit — printing them on every row turned a scannable list into a wall of text. */}
                    <div class="nudge-card-top">
                      <div class="nudge-card-title">
                        <h4>{item.name}</h4>
                      </div>
                      <div class="nudge-actions">
                        <button type="button" onClick={() => open(item)}>
                          {language.t("common.edit")}
                        </button>
                        <button type="button" onClick={() => void remove(item)}>
                          {language.t("common.delete")}
                        </button>
                      </div>
                      <Switch
                        checked={item.enabled !== false}
                        onChange={(enabled) =>
                          void persist(nudges().map((entry) => (entry.id === item.id ? { ...entry, enabled } : entry)))
                        }
                        hideLabel
                      >
                        {item.name}
                      </Switch>
                    </div>
                  </article>
                )}
              </For>
            </div>
          </div>
        </Show>

        <Show when={editingID() !== undefined}>
          <div ref={editor} class="settings-v2-section nudge-editor" data-component="settings-nudges-editor">
            <h3 class="settings-v2-section-title">
              {editingID() ? language.t("settings.nudges.edit") : language.t("settings.nudges.add")}
            </h3>
            <TextInputV2
              appearance="base"
              value={draft().name}
              placeholder={language.t("settings.nudges.field.name")}
              onInput={(event) => setDraft((item) => ({ ...item, name: event.currentTarget.value }))}
            />
            <div class="nudge-category-row">
              <span>{language.t("settings.nudges.field.category")}</span>
              <SelectV2
                appearance="inline"
                options={categoryOptions()}
                current={categoryOptions().find((option) => option.value === NudgeDefinition.categoryOf(draft()))}
                value={(option) => option.value}
                label={(option) => option.label}
                onSelect={(option) => option && setDraft((item) => ({ ...item, category: option.value }))}
              />
            </div>
            <SelectV2
              appearance="inline"
              options={hookOptions()}
              current={hookOptions().find((option) => option.value === draft().hook.type)}
              value={(option) => option.value}
              label={(option) => option.label}
              onSelect={(option) => option && setDraft((item) => ({ ...item, hook: hookFor(option.value) }))}
            />
            <Show when={draft().hook.type === "text-match" || draft().hook.type === "write-match"}>
              <TextInputV2
                appearance="base"
                value={(draft().hook as { pattern: string }).pattern}
                placeholder={language.t("settings.nudges.field.pattern")}
                spellcheck={false}
                onInput={(event) => patchHook({ pattern: event.currentTarget.value })}
              />
            </Show>
            <Show when={draft().hook.type === "tool-call"}>
              <TextInputV2
                appearance="base"
                value={(draft().hook as { tool: string }).tool}
                placeholder={language.t("settings.nudges.field.tool")}
                spellcheck={false}
                onInput={(event) => patchHook({ tool: event.currentTarget.value })}
              />
              <div class="settings-v2-models-row-actions">
                <For each={toolChoices()}>
                  {(tool) => (
                    <ButtonV2
                      size="small"
                      variant={(draft().hook as { tool: string }).tool === tool ? "gold" : "neutral"}
                      onClick={() => patchHook({ tool })}
                    >
                      {tool}
                    </ButtonV2>
                  )}
                </For>
              </div>
            </Show>
            <Show when={draft().hook.type === "shell-command"}>
              <TextInputV2
                appearance="base"
                value={(draft().hook as { pattern: string }).pattern}
                placeholder={language.t("settings.nudges.field.shellPattern")}
                spellcheck={false}
                onInput={(event) => patchHook({ pattern: event.currentTarget.value })}
              />
              <NudgeFieldHelp
                label={language.t("settings.nudges.field.shellPattern")}
                summary={language.t("settings.nudges.shellPattern.description")}
                detail={language.t("settings.nudges.shellPattern.description.more")}
              />
            </Show>
            <Show when={draft().hook.type === "tool-call" || draft().hook.type === "shell-command"}>
              <div class="nudge-phase-picker" role="group" aria-label={language.t("settings.nudges.phase.title")}>
                <For each={["before", "after"] as const}>
                  {(phase) => (
                    <button
                      type="button"
                      class="nudge-phase-option"
                      data-active={(draft().hook as { phase?: string }).phase === phase}
                      aria-pressed={(draft().hook as { phase?: string }).phase === phase}
                      onClick={() => patchHook({ phase })}
                    >
                      <strong>{language.t(`settings.nudges.phase.${phase}`)}</strong>
                      <span>{language.t(`settings.nudges.phase.${phase}.description`)}</span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <Show when={draft().hook.type === "mcp-call"}>
              <TextInputV2
                appearance="base"
                value={(draft().hook as { server: string }).server}
                placeholder={language.t("settings.nudges.field.mcp")}
                spellcheck={false}
                onInput={(event) => patchHook({ server: event.currentTarget.value })}
              />
              <Show when={mcpChoices().length > 0}>
                <div class="settings-v2-models-row-actions">
                  <For each={mcpChoices()}>
                    {(server) => (
                      <ButtonV2
                        size="small"
                        variant={(draft().hook as { server: string }).server === server ? "gold" : "neutral"}
                        onClick={() => patchHook({ server })}
                      >
                        {server}
                      </ButtonV2>
                    )}
                  </For>
                </div>
              </Show>
            </Show>
            <Show when={draft().hook.type === "file-read" || draft().hook.type === "file-write"}>
              <TextInputV2
                appearance="base"
                value={(draft().hook as { extension: string }).extension}
                placeholder={language.t("settings.nudges.field.extension")}
                spellcheck={false}
                onInput={(event) => patchHook({ extension: event.currentTarget.value })}
              />
            </Show>
            <Show when={draft().hook.type === "announced-tool"}>
              <TextareaV2
                class="settings-v2-textarea"
                rows={6}
                value={phrasesOf().join("\n")}
                placeholder={language.t("settings.nudges.field.phrases")}
                spellcheck={false}
                data-action="nudge-phrases"
                onChange={(event) => setPhrases(event.currentTarget.value)}
              />
              <Show when={AnnouncedTool.invalidPhrases(phrasesOf()).length > 0}>
                <p class="text-[12px] text-v2-state-fg-danger" data-slot="nudge-phrases-invalid">
                  {language.t("settings.nudges.phrases.invalid", { phrases: AnnouncedTool.invalidPhrases(phrasesOf()).join(", ") })}
                </p>
              </Show>
              <NudgeFieldHelp
                label={language.t("settings.nudges.field.phrases")}
                summary={language.t("settings.nudges.phrases.description")}
                detail={language.t("settings.nudges.phrases.description.more")}
              />
            </Show>
            <Show when={draft().hook.type === "javascript"}>
              <TextareaV2
                class="settings-v2-textarea"
                rows={4}
                value={(draft().hook as { code: string }).code}
                placeholder={language.t("settings.nudges.field.javascript")}
                spellcheck={false}
                onInput={(event) => patchHook({ code: event.currentTarget.value })}
              />
              <NudgeFieldHelp
                label={language.t("settings.nudges.field.javascript")}
                summary={language.t("settings.nudges.javascript.description")}
                detail={language.t("settings.nudges.javascript.description.more")}
              />
            </Show>
            <Show when={draft().hook.type === "resource-pressure"}>
              <SelectV2
                appearance="inline"
                options={(["either", "warning", "floor"] as const).map((value) => ({
                  value,
                  label: language.t(RESOURCE_KEY[value]),
                }))}
                current={(["either", "warning", "floor"] as const)
                  .map((value) => ({ value, label: language.t(RESOURCE_KEY[value]) }))
                  .find((option) => option.value === (draft().hook as { level: string }).level)}
                value={(option) => option.value}
                label={(option) => option.label}
                onSelect={(option) => option && patchHook({ level: option.value })}
              />
            </Show>
            <Show when={draft().hook.type === "time-of-day"}>
              <div class="settings-v2-models-row-actions">
                <TextInputV2
                  type="time"
                  appearance="base"
                  value={(draft().hook as { after: string }).after}
                  onInput={(event) => patchHook({ after: event.currentTarget.value })}
                />
                <TextInputV2
                  type="time"
                  appearance="base"
                  value={(draft().hook as { before: string }).before}
                  onInput={(event) => patchHook({ before: event.currentTarget.value })}
                />
              </div>
            </Show>
            <Show when={draft().hook.type === "interval"}>
              <label class="nudge-interval-field">
                <span>{language.t("settings.nudges.field.interval")}</span>
                <SettingsNumberFieldV2
                  value={() => (draft().hook as { minutes: number }).minutes}
                  onCommit={(minutes) => setDraft((item) => ({ ...item, hook: { type: "interval", minutes } }))}
                  min={1}
                  max={10080}
                  ariaLabel={language.t("settings.nudges.field.interval")}
                />
              </label>
              <NudgeFieldHelp
                label={language.t("settings.nudges.field.interval")}
                summary={language.t("settings.nudges.interval.description")}
                detail={language.t("settings.nudges.interval.description.more")}
              />
            </Show>
            <Show when={draft().hook.type === "script"}>
              <TextInputV2
                appearance="base"
                value={(draft().hook as { command: string }).command}
                placeholder={language.t("settings.nudges.field.hookScript")}
                spellcheck={false}
                onInput={(event) => patchHook({ command: event.currentTarget.value })}
              />
            </Show>
            <Show when={draft().hook.type === "repeated-tool"}>
              <TextInputV2
                appearance="base"
                value={(draft().hook as { tool: string }).tool}
                placeholder={language.t("settings.nudges.field.tool")}
                spellcheck={false}
                onInput={(event) => patchHook({ tool: event.currentTarget.value })}
              />
              <label class="nudge-interval-field">
                <span>{language.t("settings.nudges.field.repeatCount")}</span>
                <SettingsNumberFieldV2
                  value={() => (draft().hook as { count?: number }).count ?? 3}
                  onCommit={(count) =>
                    setDraft((item) => ({ ...item, hook: { ...item.hook, count } as ConfigNudge.Hook }))
                  }
                  min={2}
                  max={20}
                  ariaLabel={language.t("settings.nudges.field.repeatCount")}
                />
              </label>
              <SelectV2
                appearance="inline"
                options={(["identical", "failure"] as const).map((value) => ({
                  value,
                  label: language.t(`settings.nudges.repeatKind.${value}`),
                }))}
                current={(["identical", "failure"] as const)
                  .map((value) => ({ value, label: language.t(`settings.nudges.repeatKind.${value}`) }))
                  .find((option) => option.value === (draft().hook as { kind?: string }).kind)}
                value={(option) => option.value}
                label={(option) => option.label}
                onSelect={(option) => option && patchHook({ kind: option.value })}
              />
            </Show>
            <Show when={draft().hook.type === "empty-turn"}>
              <label class="nudge-interval-field">
                <span>{language.t("settings.nudges.field.emptyTurnCount")}</span>
                <SettingsNumberFieldV2
                  value={() => (draft().hook as { count?: number }).count ?? 1}
                  onCommit={(count) =>
                    setDraft((item) => ({ ...item, hook: { ...item.hook, count } as ConfigNudge.Hook }))
                  }
                  min={1}
                  max={5}
                  ariaLabel={language.t("settings.nudges.field.emptyTurnCount")}
                />
              </label>
            </Show>
            <Show when={draft().hook.type === "markdown-budget"}>
              <label class="nudge-interval-field">
                <span>{language.t("settings.nudges.field.markdownCount")}</span>
                <SettingsNumberFieldV2
                  value={() => (draft().hook as { count?: number }).count ?? 20}
                  onCommit={(count) =>
                    setDraft((item) => ({ ...item, hook: { ...item.hook, count } as ConfigNudge.Hook }))
                  }
                  min={1}
                  max={1_000}
                  ariaLabel={language.t("settings.nudges.field.markdownCount")}
                />
              </label>
              <NudgeFieldHelp
                label={language.t("settings.nudges.field.markdownCount")}
                summary={language.t("settings.nudges.markdownBudget.description")}
                detail={language.t("settings.nudges.markdownBudget.description.more")}
              />
            </Show>
            <Show when={draft().hook.type === "step-tokens"}>
              <SelectV2
                appearance="inline"
                options={(["reasoning", "answer", "tool"] as const).map((value) => ({
                  value,
                  label: language.t(`settings.nudges.stepTokens.channel.${value}`),
                }))}
                current={(["reasoning", "answer", "tool"] as const)
                  .map((value) => ({ value, label: language.t(`settings.nudges.stepTokens.channel.${value}`) }))
                  .find((option) => option.value === (draft().hook as { channel: string }).channel)}
                value={(option) => option.value}
                label={(option) => option.label}
                onSelect={(option) => option && patchHook({ channel: option.value })}
              />
              <label class="nudge-interval-field">
                <span>{language.t("settings.nudges.field.stepTokens")}</span>
                <SettingsNumberFieldV2
                  value={() => (draft().hook as { tokens: number }).tokens}
                  onCommit={(tokens) =>
                    setDraft((item) => ({ ...item, hook: { ...item.hook, tokens } as ConfigNudge.Hook }))
                  }
                  min={1}
                  max={1_000_000}
                  ariaLabel={language.t("settings.nudges.field.stepTokens")}
                  tokens
                />
              </label>
              <NudgeFieldHelp
                label={language.t("settings.nudges.field.stepTokens")}
                summary={language.t("settings.nudges.stepTokens.description")}
                detail={language.t("settings.nudges.stepTokens.description.more")}
              />
            </Show>
            <Show when={draft().hook.type === "ask"}>
              <TextareaV2
                class="settings-v2-textarea"
                rows={3}
                value={(draft().hook as { question: string }).question}
                placeholder={language.t("settings.nudges.field.question")}
                onInput={(event) => patchHook({ question: event.currentTarget.value })}
              />
              <NudgeFieldHelp
                label={language.t("settings.nudges.field.question")}
                summary={language.t("settings.nudges.ask.description")}
                detail={language.t("settings.nudges.ask.description.more")}
              />
            </Show>
            <Show when={draft().hook.type === "prompt"}>
              <TextareaV2
                class="settings-v2-textarea"
                rows={3}
                value={(draft().hook as { request: string }).request}
                placeholder={language.t("settings.nudges.field.request")}
                onInput={(event) => patchHook({ request: event.currentTarget.value })}
              />
              <NudgeFieldHelp
                label={language.t("settings.nudges.field.request")}
                summary={language.t("settings.nudges.prompt.description")}
                detail={language.t("settings.nudges.prompt.description.more")}
              />
            </Show>
            <Show when={draft().hook.type !== "prompt"}>
              <TextareaV2
                class="settings-v2-textarea"
                rows={5}
                value={draft().text}
                placeholder={language.t("settings.nudges.field.text")}
                onInput={(event) => setDraft((item) => ({ ...item, text: event.currentTarget.value }))}
              />
              <NudgeFieldHelp
                label={language.t("settings.nudges.field.text")}
                summary={language.t("settings.nudges.text.description")}
                detail={language.t("settings.nudges.text.description.more")}
              />
            </Show>
            <TextInputV2
              appearance="base"
              value={draft().script ?? ""}
              placeholder={language.t("settings.nudges.field.script")}
              spellcheck={false}
              onInput={(event) => setDraft((item) => ({ ...item, script: event.currentTarget.value }))}
            />
            <Show when={draft().default === true}>
              <p class="settings-v2-field-description" style={{ color: "var(--v2-state-gold-text, #d4a017)" }}>
                {language.t("settings.nudges.defaultBadge")}
              </p>
            </Show>
            <div class="nudge-props">
              <div class="nudge-props-head">
                <h4>{language.t("settings.nudges.properties.title")}</h4>
                <p>{language.t("settings.nudges.properties.description")}</p>
              </div>
              <Show when={visibleProps().includes("wake")}>
                <div class="nudge-prop" data-prop="wake">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.wake")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("wake")}
                    >
                      ×
                    </button>
                  </div>
                  <NudgeFieldHelp
                    label={language.t("settings.nudges.field.wake")}
                    summary={language.t("settings.nudges.wake.description")}
                    detail={language.t("settings.nudges.wake.description.more")}
                  />
                  <Switch
                    checked={draft().wake === true}
                    onChange={(wake) => setDraft((item) => ({ ...item, wake }))}
                    hideLabel
                  >
                    {language.t("settings.nudges.field.wake")}
                  </Switch>
                </div>
              </Show>
              <Show when={visibleProps().includes("spammable")}>
                <div class="nudge-prop" data-prop="spammable">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.spammable")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("spammable")}
                    >
                      ×
                    </button>
                  </div>
                  <NudgeFieldHelp
                    label={language.t("settings.nudges.field.spammable")}
                    summary={language.t("settings.nudges.spammable.description")}
                    detail={language.t("settings.nudges.spammable.description.more")}
                  />
                  <Switch
                    checked={draft().spammable === true}
                    onChange={(spammable) => setDraft((item) => ({ ...item, spammable }))}
                    hideLabel
                  >
                    {language.t("settings.nudges.field.spammable")}
                  </Switch>
                </div>
              </Show>
              <Show when={visibleProps().includes("minSubordinates")}>
                <div class="nudge-prop" data-prop="minSubordinates">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.minSubordinates")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("minSubordinates")}
                    >
                      ×
                    </button>
                  </div>
                  <p class="settings-v2-field-description">
                    {language.t("settings.nudges.minSubordinates.description")}
                  </p>
                  <SettingsNumberFieldV2
                    value={() => draft().minSubordinates ?? 1}
                    onCommit={(minSubordinates) =>
                      setDraft((item) => ({ ...item, minSubordinates: minSubordinates || undefined }))
                    }
                    min={0}
                    max={50}
                    ariaLabel={language.t("settings.nudges.field.minSubordinates")}
                  />
                </div>
              </Show>
              <Show when={visibleProps().includes("requireNoSubordinates")}>
                <div class="nudge-prop" data-prop="requireNoSubordinates">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.requireNoSubordinates")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("requireNoSubordinates")}
                    >
                      ×
                    </button>
                  </div>
                  <p class="settings-v2-field-description">
                    {language.t("settings.nudges.requireNoSubordinates.description")}
                  </p>
                  <Switch
                    checked={draft().requireNoSubordinates === true}
                    onChange={(requireNoSubordinates) => setDraft((item) => ({ ...item, requireNoSubordinates }))}
                    hideLabel
                  >
                    {language.t("settings.nudges.field.requireNoSubordinates")}
                  </Switch>
                </div>
              </Show>
              <Show when={visibleProps().includes("tokenRate")}>
                <div class="nudge-prop" data-prop="tokenRate">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.tokenRate")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("tokenRate")}
                    >
                      ×
                    </button>
                  </div>
                  <p class="settings-v2-field-description">{language.t("settings.nudges.tokenRate.description")}</p>
                  <div class="settings-v2-models-row-actions">
                    <SettingsNumberFieldV2
                      value={() => draft().tokenRate?.tokens ?? 5_000}
                      onCommit={(tokens) =>
                        setDraft((item) => ({
                          ...item,
                          tokenRate: { tokens, windowSeconds: item.tokenRate?.windowSeconds ?? 3_600 },
                        }))
                      }
                      min={0}
                      max={1_000_000}
                      ariaLabel={language.t("settings.nudges.field.tokenRateTokens")}
                      tokens
                    />
                    <SettingsNumberFieldV2
                      value={() => draft().tokenRate?.windowSeconds ?? 3_600}
                      onCommit={(windowSeconds) =>
                        setDraft((item) => ({
                          ...item,
                          tokenRate: { tokens: item.tokenRate?.tokens ?? 0, windowSeconds },
                        }))
                      }
                      min={60}
                      max={86_400}
                      ariaLabel={language.t("settings.nudges.field.tokenRateWindow")}
                    />
                  </div>
                </div>
              </Show>
              <Show when={visibleProps().includes("requireTmpFolder")}>
                <div class="nudge-prop" data-prop="requireTmpFolder">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.requireTmpFolder")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("requireTmpFolder")}
                    >
                      ×
                    </button>
                  </div>
                  <p class="settings-v2-field-description">
                    {language.t("settings.nudges.requireTmpFolder.description")}
                  </p>
                  <Switch
                    checked={draft().requireTmpFolder === true}
                    onChange={(requireTmpFolder) => setDraft((item) => ({ ...item, requireTmpFolder }))}
                    hideLabel
                  >
                    {language.t("settings.nudges.field.requireTmpFolder")}
                  </Switch>
                </div>
              </Show>
              <Show when={visibleProps().includes("clearChat")}>
                <div class="nudge-prop" data-prop="clearChat">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.clearChat")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("clearChat")}
                    >
                      ×
                    </button>
                  </div>
                  <p class="settings-v2-field-description">{language.t("settings.nudges.clearChat.description")}</p>
                  <Switch
                    checked={draft().clearChat === true}
                    onChange={(clearChat) => setDraft((item) => ({ ...item, clearChat }))}
                    hideLabel
                  >
                    {language.t("settings.nudges.field.clearChat")}
                  </Switch>
                </div>
              </Show>
              <Show when={visibleProps().includes("forceCompaction")}>
                <div class="nudge-prop" data-prop="forceCompaction">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.forceCompaction")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("forceCompaction")}
                    >
                      ×
                    </button>
                  </div>
                  <p class="settings-v2-field-description">
                    {language.t("settings.nudges.forceCompaction.description")}
                  </p>
                  <Switch
                    checked={draft().forceCompaction === true}
                    onChange={(forceCompaction) => setDraft((item) => ({ ...item, forceCompaction }))}
                    hideLabel
                  >
                    {language.t("settings.nudges.field.forceCompaction")}
                  </Switch>
                </div>
              </Show>
              <Show when={visibleProps().includes("compactingBreak")}>
                <div class="nudge-prop" data-prop="compactingBreak">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.compactingBreak")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("compactingBreak")}
                    >
                      ×
                    </button>
                  </div>
                  <NudgeFieldHelp
                    label={language.t("settings.nudges.field.compactingBreak")}
                    summary={language.t("settings.nudges.compactingBreak.description")}
                    detail={language.t("settings.nudges.compactingBreak.description.more")}
                  />
                  <Switch
                    checked={draft().compactingBreak === true}
                    onChange={(compactingBreak) => setDraft((item) => ({ ...item, compactingBreak }))}
                    hideLabel
                  >
                    {language.t("settings.nudges.field.compactingBreak")}
                  </Switch>
                </div>
              </Show>
              <Show when={visibleProps().includes("stuckDetected")}>
                <div class="nudge-prop" data-prop="stuckDetected">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.stuckDetected")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("stuckDetected")}
                    >
                      ×
                    </button>
                  </div>
                  <NudgeFieldHelp
                    label={language.t("settings.nudges.field.stuckDetected")}
                    summary={language.t("settings.nudges.stuckDetected.description")}
                    detail={language.t("settings.nudges.stuckDetected.description.more")}
                  />
                  <Switch
                    checked={draft().stuckDetected === true}
                    onChange={(stuckDetected) => setDraft((item) => ({ ...item, stuckDetected }))}
                    hideLabel
                  >
                    {language.t("settings.nudges.field.stuckDetected")}
                  </Switch>
                </div>
              </Show>
              <Show when={visibleProps().includes("stopOfficer")}>
                <div class="nudge-prop" data-prop="stopOfficer">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.stopOfficer")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("stopOfficer")}
                    >
                      ×
                    </button>
                  </div>
                  <p class="settings-v2-field-description">{language.t("settings.nudges.stopOfficer.description")}</p>
                  <Switch
                    checked={draft().stopOfficer === true}
                    onChange={(stopOfficer) => setDraft((item) => ({ ...item, stopOfficer }))}
                    hideLabel
                  >
                    {language.t("settings.nudges.field.stopOfficer")}
                  </Switch>
                </div>
              </Show>
              <Show when={visibleProps().includes("sleepSeconds")}>
                <div class="nudge-prop" data-prop="sleepSeconds">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.sleepSeconds")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("sleepSeconds")}
                    >
                      ×
                    </button>
                  </div>
                  <p class="settings-v2-field-description">
                    {language.t("settings.nudges.sleepSeconds.description")}
                  </p>
                  <SettingsNumberFieldV2
                    value={() => draft().sleepSeconds ?? 60}
                    onCommit={(sleepSeconds) =>
                      setDraft((item) => ({ ...item, sleepSeconds: sleepSeconds || undefined }))
                    }
                    min={0}
                    max={86_400}
                    ariaLabel={language.t("settings.nudges.field.sleepSeconds")}
                  />
                </div>
              </Show>
              <Show when={visibleProps().includes("cooldownSeconds")}>
                <div class="nudge-prop" data-prop="cooldownSeconds">
                  <div class="nudge-prop-head">
                    <span class="nudge-prop-tag">{language.t("settings.nudges.field.cooldownSeconds")}</span>
                    <button
                      type="button"
                      class="nudge-prop-remove"
                      aria-label={language.t("settings.nudges.properties.remove")}
                      onClick={() => removeProp("cooldownSeconds")}
                    >
                      ×
                    </button>
                  </div>
                  <p class="settings-v2-field-description">
                    {language.t("settings.nudges.cooldownSeconds.description")}
                  </p>
                  <SettingsNumberFieldV2
                    value={() => draft().cooldownSeconds ?? 600}
                    onCommit={(cooldownSeconds) =>
                      setDraft((item) => ({ ...item, cooldownSeconds: cooldownSeconds || undefined }))
                    }
                    min={0}
                    max={86_400}
                    ariaLabel={language.t("settings.nudges.field.cooldownSeconds")}
                  />
                </div>
              </Show>
              <Show when={remainingProps().length > 0}>
                <div class="nudge-props-add">
                  <SelectV2
                    appearance="inline"
                    options={remainingProps()}
                    current={remainingProps().find((option) => option.key === propToAdd())}
                    value={(option) => option.key}
                    label={(option) => language.t(option.title)}
                    onSelect={(option) => option && setPropToAdd(option.key)}
                  />
                  <ButtonV2 size="small" variant="neutral" onClick={addProp}>
                    {language.t("settings.nudges.properties.add")}
                  </ButtonV2>
                </div>
              </Show>
            </div>
            <Show when={error()}>
              {(message) => (
                <p class="settings-v2-field-description" style={{ color: "var(--v2-state-danger-text, #ef4444)" }}>
                  {message()}
                </p>
              )}
            </Show>
            <div class="settings-v2-models-row-actions">
              <ButtonV2 size="small" variant="neutral" onClick={() => void save()}>
                {language.t("common.save")}
              </ButtonV2>
              <ButtonV2 size="small" variant="ghost-muted" onClick={() => setEditingID(undefined)}>
                {language.t("common.cancel")}
              </ButtonV2>
            </div>
          </div>
        </Show>
      </div>
    </div>
  )
}
