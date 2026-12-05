import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { type Component, For, type JSX, Show, createEffect, createSignal, on, onCleanup, onMount } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useExpertise } from "@/context/expertise"
import { useNovaGarbStatus } from "@/utils/novagarb-status"
import { useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { instanceFetch } from "@/utils/instance-fetch"
import { showToast } from "@/utils/toast"
import type { Affect, EmotionSettings, Felt } from "@/components/settings-v2/emotion-stir"
import { Popover } from "@novaclaw/ui/popover"
import { AffectCatalog } from "@novaclaw/core/affect/catalog"
import { AffectDictionary } from "@novaclaw/core/affect/dictionary"
import { AffectSensitivity } from "@novaclaw/core/affect/sensitivity"
import { EmotionStir, type Excitement } from "./emotion-stir"
import { FeltSlider, type Knob } from "./felt-slider"
import { halfLifeAt, halfLifePosition, halfLifeText, intervalText, strengthAt, strengthPosition, strengthText } from "./felt-scale"
import { SettingsExplainV2 } from "./explain"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"

export const SENSITIVITY_KNOBS = ["faint", "clear", "overwhelming"] as const

export const sensitivityKnobs = (sensitivity: AffectSensitivity.Sensitivity, label: (grade: string) => string): Knob[] => [
  { id: "faint", kind: "low", position: strengthPosition(sensitivity.faint), label: label("faint"), valueText: strengthText(sensitivity.faint) },
  { id: "overwhelming", kind: "high", position: strengthPosition(sensitivity.overwhelming), label: label("overwhelming"), valueText: strengthText(sensitivity.overwhelming) },
  { id: "clear", kind: "value", position: strengthPosition(sensitivity.clear), label: label("clear"), valueText: strengthText(sensitivity.clear) },
]

export const feelsOf = (config: Record<string, unknown> | undefined): boolean =>
  config?.["emotions"] === true && config["visceralMode"] === true

export const chatOf = (agentID: string): string => `ses_${agentID}`

export const REFRESH_MS = 3_000

export const STATE_HELP = [
  "what",
  "cap",
  "sharp",
  "fade",
  "scale",
  "lingering",
  "together",
  "lock",
  "closed",
  "usage",
  "stays",
  "soothe",
  "mood",
] as const

export type FeltPart = "floor" | "sharp" | "cap" | "lingering"

export const MAX_FADE = 0.95

export interface FeltChange {
  readonly level?: number
  readonly lock?: boolean
  readonly part?: FeltPart
  readonly fade?: number
  readonly scale?: number
  readonly realTime?: boolean
  readonly every?: number
  readonly halfLife?: number | "never"
}

export type FeltKnob = "floor" | "sharp" | "cap" | "lingering" | "fade" | "halfLife"

export const feltKey = (felt: Pick<Felt, "emotion" | "subject">): string => `${felt.emotion}\u0000${felt.subject}`

const knobValue = (felt: Felt, knob: FeltKnob): number =>
  knob === "sharp"
    ? felt.phasic
    : knob === "lingering"
      ? felt.tonic
      : knob === "cap"
        ? (felt.cap ?? 1)
        : knob === "floor"
          ? (felt.floor ?? 0)
          : knob === "fade"
            ? (felt.fade ?? 0)
            : (felt.halfLife ?? Number.POSITIVE_INFINITY)

const LockButton: Component<{ locked: boolean; action: string; onLock: (lock: boolean) => void; disabled?: boolean }> = (props) => {
  const language = useLanguage()
  return (
    <button
      type="button"
      data-action={props.action}
      aria-pressed={props.locked}
      disabled={props.disabled}
      title={language.t(props.locked ? "officer.emotions.state.unlock" : "officer.emotions.state.lock")}
      aria-label={language.t(props.locked ? "officer.emotions.state.unlock" : "officer.emotions.state.lock")}
      class="shrink-0 rounded px-1.5 py-0.5 text-[12px] leading-none hover:bg-v2-background-bg-layer-03 disabled:opacity-40"
      classList={{ "bg-[#d4af37]/20 text-[#d4af37]": props.locked, "opacity-50": !props.locked }}
      onClick={() => props.onLock(!props.locked)}
    >
      {props.locked ? "🔒" : "🔓"}
    </button>
  )
}

const FeltRow: Component<{
  label: string
  help: string
  slot: string
  value: string
  side?: JSX.Element
  sideTitle?: string
  sideSlot?: string
  lock?: JSX.Element
  children: JSX.Element
}> = (props) => (
  <div data-slot="officer-felt-part" data-part={props.slot} class="flex items-center gap-2">
    <span class="w-24 shrink-0 truncate text-[11px] text-v2-text-text-muted" title={props.help}>
      {props.label}
    </span>
    {props.children}
    <span data-slot={`officer-felt-${props.slot}-value`} class="w-12 shrink-0 text-right text-[11px] tabular-nums text-v2-text-text-muted">
      {props.value}
    </span>
    <span
      data-slot={props.sideSlot}
      title={props.sideTitle}
      class="w-28 shrink-0 truncate text-right text-[11px] tabular-nums text-[#d4af37]"
    >
      {props.side}
    </span>
    <Show when={props.lock} fallback={<span class="w-[26px] shrink-0" />}>
      {props.lock}
    </Show>
  </div>
)

const SettingSlider: Component<{ label: string; help: string; text: string; slot: string; children: JSX.Element }> = (props) => (
  <div class="flex flex-col gap-1">
    <div class="flex items-baseline justify-between gap-2 text-[11px] text-v2-text-text-muted">
      <span title={props.help}>{props.label}</span>
      <span data-slot={props.slot} class="tabular-nums text-[#d4af37]">
        {props.text}
      </span>
    </div>
    <div class="flex px-1">{props.children}</div>
  </div>
)

export const DRAFT_HOLD_MS = 8_000

export const keepDraft = (draft: number, server: number | undefined, releasedAt: number, now: number): boolean => {
  if (server === undefined || now - releasedAt > DRAFT_HOLD_MS) return false
  if (!Number.isFinite(draft) || !Number.isFinite(server)) return Number.isFinite(draft) !== Number.isFinite(server)
  return Math.abs(draft - server) > 1e-3 * Math.max(1e-3, Math.abs(draft))
}

export const EmotionalState: Component<{
  affect?: Affect
  onForget: (felt: Felt) => void
  onForgetAll: () => void
  onSet?: (felt: Felt, change: FeltChange) => void
}> = (props) => {
  const language = useLanguage()
  const [rows, setRows] = createStore<{ list: (Felt & { key: string })[] }>({ list: [] })
  createEffect(() =>
    setRows(
      "list",
      reconcile(
        (props.affect?.felt ?? []).map((item) => ({ ...item, key: feltKey(item) })),
        { key: "key" },
      ),
    ),
  )
  const felt = () => rows.list
  const [drafts, setDrafts] = createSignal<Record<string, number>>({})
  const dragging = new Set<string>()
  const released = new Map<string, number>()
  createEffect(
    on(
      () => props.affect,
      (affect) =>
        setDrafts((current) =>
          Object.fromEntries(
            Object.entries(current).filter(([key, value]) => {
              if (dragging.has(key)) return true
              const [emotion, subject, knob] = key.split("\u0000")
              const item = affect?.felt.find((felt) => felt.emotion === emotion && felt.subject === subject)
              const server = item === undefined ? undefined : knobValue(item, knob as FeltKnob)
              const kept = keepDraft(value, server, released.get(key) ?? 0, Date.now())
              if (!kept) released.delete(key)
              return kept
            }),
          ),
        ),
      { defer: true },
    ),
  )
  const draftKey = (item: Felt, knob: FeltKnob) => `${feltKey(item)}\u0000${knob}`
  const valueOf = (item: Felt, knob: FeltKnob) => drafts()[draftKey(item, knob)] ?? knobValue(item, knob)
  const [held, setHeld] = createSignal<string>()
  const drag = (item: Felt, knob: FeltKnob, value: number) => {
    setHeld(draftKey(item, knob))
    dragging.add(draftKey(item, knob))
    setDrafts((current) => ({ ...current, [draftKey(item, knob)]: value }))
  }
  const changeOf = (knob: FeltKnob, value: number): FeltChange =>
    knob === "fade"
      ? { fade: value }
      : knob === "halfLife"
        ? { halfLife: Number.isFinite(value) ? value : "never" }
        : { level: value, part: knob }
  const drop = (item: Felt, knob: FeltKnob, value: number) => {
    setHeld(undefined)
    dragging.delete(draftKey(item, knob))
    released.set(draftKey(item, knob), Date.now())
    setDrafts((current) => ({ ...current, [draftKey(item, knob)]: value }))
    props.onSet?.(item, changeOf(knob, value))
  }
  const strengthKnobs = (item: Felt): Knob[] => {
    const floor = valueOf(item, "floor")
    const cap = Math.max(floor, valueOf(item, "cap"))
    const strength = Math.max(floor, Math.min(cap, valueOf(item, "sharp")))
    return [
      { id: "floor", kind: "low", position: strengthPosition(floor), label: language.t("officer.emotions.part.floor"), valueText: strengthText(floor) },
      { id: "cap", kind: "high", position: strengthPosition(cap), label: language.t("officer.emotions.part.cap"), valueText: strengthText(cap) },
      { id: "sharp", kind: "value", position: strengthPosition(strength), label: language.t("officer.emotions.part.sharp"), valueText: strengthText(strength) },
    ]
  }
  const linear = (item: Felt, knob: "lingering" | "fade", max: number, text: (value: number) => string): Knob[] => [
    { id: knob, kind: "value", position: valueOf(item, knob) / max, label: language.t(`officer.emotions.part.${knob}`), valueText: text(valueOf(item, knob)) },
  ]
  const percent = (value: number) => `${Math.round(value * 100)}%`
  return (
    <div data-component="officer-emotional-state" class="flex flex-col gap-2">
      <Show
        when={felt().length > 0}
        fallback={<p class="text-[12px] text-v2-text-text-faint">{language.t("officer.emotions.state.empty")}</p>}
      >
        <For each={felt()}>
          {(item) => (
            <div
              data-slot="officer-felt"
              data-emotion={item.emotion}
              data-frozen={item.locked ? "" : undefined}
              class="rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-2"
            >
              <div class="flex items-center gap-2">
                <span class="text-[18px] leading-none">{item.icon}</span>
                <span class="min-w-0 flex-1 truncate text-[13px] text-v2-text-text-base">
                  {item.name}
                  <Show when={item.subject !== ""}>
                    <span class="text-v2-text-text-muted"> · {item.subject}</span>
                  </Show>
                </span>
                <Show when={item.latched}>
                  <span class="rounded bg-v2-background-bg-layer-03 px-1.5 text-[10px] text-v2-text-text-muted">
                    {language.t("prompt.excite.stays")}
                  </span>
                </Show>
                <span class="text-[10px] text-v2-text-text-faint">
                  {language.t(item.locked ? "officer.emotions.state.frozen" : "officer.emotions.state.freeze")}
                </span>
                <LockButton
                  locked={item.locked === true}
                  action="officer-felt-freeze"
                  onLock={(lock) => props.onSet?.(item, { lock })}
                />
              </div>
              <div class="mt-2 flex flex-col gap-1">
                <Show when={item.stings !== false}>
                  <FeltRow
                    slot="strength"
                    label={language.t("officer.emotions.part.sharp")}
                    help={language.t("officer.emotions.part.sharp.help")}
                    value={strengthText(Math.max(valueOf(item, "floor"), Math.min(valueOf(item, "cap"), valueOf(item, "sharp"))))}
                    sideSlot="officer-felt-strength-interval"
                    sideTitle={language.t("officer.emotions.state.interval.help", { every: item.every ?? 16 })}
                    side={
                      item.interval === null || item.interval === undefined
                        ? "∞"
                        : language.t("officer.emotions.state.interval", { tokens: intervalText(item.interval) })
                    }
                    lock={
                      <LockButton
                        locked={item.sharpLocked === true}
                        action="officer-felt-strength-lock"
                        onLock={(lock) => props.onSet?.(item, { lock, part: "sharp" })}
                      />
                    }
                  >
                    <FeltSlider
                      action="officer-felt-strength"
                      knobs={strengthKnobs(item)}
                      onDrag={(id, position) => drag(item, id as FeltKnob, strengthAt(position))}
                      onDrop={(id, position) => drop(item, id as FeltKnob, strengthAt(position))}
                    />
                  </FeltRow>
                </Show>
                <Show when={item.lingers !== false}>
                  <FeltRow
                    slot="lingering"
                    label={language.t("officer.emotions.part.lingering")}
                    help={language.t("officer.emotions.part.lingering.help")}
                    value={valueOf(item, "lingering").toFixed(2)}
                    sideSlot="officer-felt-lingering-halflife"
                    sideTitle={language.t("officer.emotions.part.halfLife.help")}
                    side={`½ ${halfLifeText(valueOf(item, "halfLife"))}`}
                    lock={
                      <LockButton
                        locked={item.lingeringLocked === true}
                        action="officer-felt-lingering-lock"
                        onLock={(lock) => props.onSet?.(item, { lock, part: "lingering" })}
                      />
                    }
                  >
                    <FeltSlider
                      action="officer-felt-lingering"
                      knobs={linear(item, "lingering", 1, (value) => value.toFixed(2))}
                      onDrag={(_, position) => drag(item, "lingering", position)}
                      onDrop={(_, position) => drop(item, "lingering", position)}
                    />
                  </FeltRow>
                  <Show when={held() === draftKey(item, "lingering")}>
                    <p data-slot="officer-mood-preview" class="pl-[6.5rem] text-[12px] italic text-v2-text-text-muted">
                      {valueOf(item, "lingering") >= AffectCatalog.MOOD_FLOOR
                        ? AffectCatalog.moodSentence([AffectCatalog.moodPart(item.emotion, item.subject, item.grade ?? "clear")])
                        : language.t("officer.emotions.mood.faint")}
                    </p>
                  </Show>
                </Show>
              </div>
              <div class="mt-1.5 flex items-center gap-2 text-[11px] text-v2-text-text-faint">
                <span data-slot="officer-felt-usage" class="flex-1">
                  {language.t("officer.emotions.state.usage", { count: item.fires ?? 0, tokens: item.tokens ?? 0 })}
                </span>
                <Popover
                  triggerAs="button"
                  triggerProps={
                    {
                      type: "button",
                      "data-action": "officer-felt-settings",
                      class: "rounded px-2 py-0.5 text-v2-text-text-muted hover:bg-v2-background-bg-layer-03",
                    } as never
                  }
                  trigger={language.t("officer.emotions.state.settings")}
                  class="w-[min(40rem,calc(100vw-2rem))] !max-w-[min(40rem,calc(100vw-2rem))] rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-01 p-3 shadow-lg"
                >
                  <div data-slot="officer-felt-settings" class="flex flex-col gap-2">
                    <label class="flex items-center gap-2 text-[11px] text-v2-text-text-muted">
                      <span class="w-16 shrink-0" title={language.t("officer.emotions.part.every.help")}>
                        {language.t("officer.emotions.part.every")}
                      </span>
                      <input
                        data-action="officer-felt-every"
                        type="number"
                        min="1"
                        max="100000"
                        step="1"
                        class="w-24 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-[12px] tabular-nums text-v2-text-text-base"
                        value={item.every ?? 16}
                        onChange={(event) => {
                          const value = Math.round(Number(event.currentTarget.value))
                          if (Number.isFinite(value) && value >= 1) props.onSet?.(item, { every: Math.min(100_000, value) })
                        }}
                      />
                      <span class="min-w-0 flex-1">{language.t("officer.emotions.part.every.unit")}</span>
                    </label>
                    <p class="text-[11px] leading-4 text-v2-text-text-faint">{language.t("officer.emotions.part.every.help")}</p>
                    <Show when={item.lingers !== false}>
                      <SettingSlider label={language.t("officer.emotions.part.halfLife")} help={language.t("officer.emotions.part.halfLife.help")} text={halfLifeText(valueOf(item, "halfLife"))} slot="officer-felt-halflife-text">
                        <FeltSlider
                          action="officer-felt-halflife"
                          knobs={[
                            {
                              id: "halfLife",
                              kind: "value",
                              position: halfLifePosition(valueOf(item, "halfLife")),
                              label: language.t("officer.emotions.part.halfLife"),
                              valueText: halfLifeText(valueOf(item, "halfLife")),
                            },
                          ]}
                          onDrag={(_, position) => drag(item, "halfLife", halfLifeAt(position))}
                          onDrop={(_, position) => drop(item, "halfLife", halfLifeAt(position))}
                        />
                      </SettingSlider>
                    </Show>
                    <SettingSlider label={language.t("officer.emotions.part.fade")} help={language.t("officer.emotions.part.fade.help")} text={percent(valueOf(item, "fade"))} slot="officer-felt-fade-text">
                      <FeltSlider
                        action="officer-felt-fade"
                        knobs={linear(item, "fade", MAX_FADE, percent)}
                        onDrag={(_, position) => drag(item, "fade", position * MAX_FADE)}
                        onDrop={(_, position) => drop(item, "fade", position * MAX_FADE)}
                      />
                    </SettingSlider>
                    <label class="flex items-center gap-2 text-[11px] text-v2-text-text-muted">
                      <span class="w-16 shrink-0" title={language.t("officer.emotions.part.scale.help")}>
                        {language.t("officer.emotions.part.scale")}
                      </span>
                      <input
                        data-action="officer-felt-scale"
                        type="number"
                        min="1"
                        max="400"
                        step="1"
                        class="w-20 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-[12px] tabular-nums text-v2-text-text-base"
                        value={item.scale ?? 24}
                        onChange={(event) => {
                          const value = Math.round(Number(event.currentTarget.value))
                          if (Number.isFinite(value) && value >= 1) props.onSet?.(item, { scale: Math.min(400, value) })
                        }}
                      />
                      <span class="min-w-0 flex-1">{language.t("officer.emotions.part.scale.unit")}</span>
                    </label>
                    <p data-slot="officer-felt-line" class="text-[11px] text-[#d4af37]" title={language.t("officer.emotions.state.perTrigger.help")}>
                      {language.t("officer.emotions.state.perTrigger", { tokens: item.perTrigger ?? 0 })}
                    </p>
                    <label class="flex items-center gap-2 text-[11px] text-v2-text-text-muted" title={language.t("officer.emotions.part.realTime.help")}>
                      <input
                        data-action="officer-felt-realtime"
                        type="checkbox"
                        class="accent-[#d4af37]"
                        checked={item.realTime === true}
                        onChange={(event) => props.onSet?.(item, { realTime: event.currentTarget.checked })}
                      />
                      <span>{language.t("officer.emotions.part.realTime")}</span>
                    </label>
                    <p class="text-[11px] leading-4 text-v2-text-text-faint">{language.t("officer.emotions.part.realTime.help")}</p>
                  </div>
                </Popover>
                <button
                  type="button"
                  data-action="officer-felt-forget"
                  class="rounded px-2 py-0.5 text-v2-text-text-muted hover:bg-v2-background-bg-layer-03"
                  onClick={() => props.onForget(item)}
                >
                  {language.t("officer.emotions.forget")}
                </button>
              </div>
            </div>
          )}
        </For>
        <button
          type="button"
          data-action="officer-felt-forget-all"
          class="self-end rounded-md px-2 py-1 text-[12px] text-v2-text-text-muted hover:bg-v2-background-bg-layer-01"
          onClick={() => props.onForgetAll()}
        >
          {language.t("officer.emotions.forgetAll")}
        </button>
      </Show>
    </div>
  )
}

export const OfficerEmotions: Component<{
  agentID: string
  name?: () => string | undefined
  config: () => Record<string, unknown> | undefined
  onChanged?: () => void
}> = (props) => {
  const language = useLanguage()
  const expertise = useExpertise()
  const novaGarb = useNovaGarbStatus()
  const introspecting = () => local().introspection ?? props.config()?.["introspection"] === true
  const serverSync = useServerSync()
  const global = useGlobal()
  const server = useServer()
  const [affect, setAffect] = createSignal<Affect>()
  const [local, setLocal] = createSignal<EmotionSettings>({})
  const on = () => local().emotions ?? feelsOf(props.config())
  const sensitivity = () => local().sensitivity ?? AffectSensitivity.of(props.config()?.["sensitivity"])
  const [sensitivityDraft, setSensitivityDraft] = createSignal<AffectSensitivity.Sensitivity>()
  const shownSensitivity = () => sensitivityDraft() ?? sensitivity()
  const sensitivityWith = (id: string, position: number) =>
    AffectSensitivity.of({ ...shownSensitivity(), [id]: Math.max(AffectSensitivity.MIN_STRENGTH, strengthAt(position)) })
  const dictionary = () =>
    AffectDictionary.entries((serverSync().data.config as { emotionDictionary?: AffectDictionary.Config }).emotionDictionary)
  const caps = () => (local().emotionVoice ?? props.config()?.["emotionVoice"]) === "caps"
  const name = () => props.name?.() ?? language.t("prompt.touch.someone")

  const call = <T,>(route: string, method = "GET", body?: unknown) => {
    const http = server.current?.http
    if (!http) return Promise.resolve(undefined)
    return instanceFetch<T>(http, { route, method, timeoutMs: 15_000, ...(body === undefined ? {} : { body }) })
  }
  const route = (tail: string) => `api/session/${encodeURIComponent(chatOf(props.agentID))}/${tail}`
  const refresh = () =>
    void call<Affect>(route("affect"))
      .then(setAffect)
      .catch(() => undefined)
  onMount(() => {
    refresh()
    const timer = setInterval(refresh, REFRESH_MS)
    onCleanup(() => clearInterval(timer))
  })

  const save = (settings: EmotionSettings) => {
    setLocal((current) => ({ ...current, ...settings }))
    return serverSync()
      .updateConfig({ agents: { [props.agentID]: settings } } as never)
      .then(() => {
        const current = server.current
        if (current) global.ensureServerCtx(current).agents.refetch()
        props.onChanged?.()
      })
      .catch((error: unknown) => {
        setLocal({})
        showToast({
          variant: "error",
          title: language.t("officer.voice.toast.failed"),
          description: error instanceof Error ? error.message : String(error),
        })
      })
  }
  const about = (felt: Felt) => ({ emotion: felt.emotion, ...(felt.subject === "" ? {} : { subject: felt.subject }) })
  const steer = (body: Record<string, unknown>) => call(route("excite"), "POST", body)
  const settled = (pending: Promise<unknown>) =>
    void pending
      .catch((error: unknown) =>
        showToast({
          variant: "error",
          title: language.t("officer.voice.toast.failed"),
          description: error instanceof Error ? error.message : String(error),
        }),
      )
      .then(() => setTimeout(refresh, 300))
  const forget = (felt: Felt) => settled(steer({ ...about(felt), forget: true }))
  const stir = (excitement: Excitement) =>
    steer({ ...excitement }).then((answer) => {
      const felt = (answer as { felt?: boolean } | undefined)?.felt === true
      if (!felt) showToast({ variant: "error", title: language.t("prompt.excite.notFelt") })
      setTimeout(refresh, 300)
      return felt
    })
  const forgetAll = () => settled(Promise.all((affect()?.felt ?? []).map((felt) => steer({ ...about(felt), forget: true }))))
  const setLevel = (felt: Felt, change: FeltChange) =>
    settled(
      steer({
        ...about(felt),
        ...(change.level === undefined ? {} : { set: change.level }),
        ...(change.lock === undefined ? {} : { lock: change.lock }),
        ...(change.part === undefined ? {} : { part: change.part }),
        ...(change.fade === undefined ? {} : { fade: change.fade }),
        ...(change.scale === undefined ? {} : { scale: change.scale }),
        ...(change.realTime === undefined ? {} : { realTime: change.realTime }),
        ...(change.every === undefined ? {} : { every: change.every }),
        ...(change.halfLife === undefined ? {} : { halfLife: change.halfLife }),
      }),
    )
  const closeFeelings = (closed: boolean) => settled(steer({ closed }))

  return (
    <div class="flex flex-col gap-4">
      <div class="settings-v2-section">
        <h3 class="settings-v2-section-title">{language.t("officer.emotions.title")}</h3>
        <SettingsListV2>
          <SettingsRowV2
            title={language.t("officer.emotions.row.title")}
            description={language.t("officer.emotions.row.description")}
            info={language.t("officer.emotions.row.more")}
          >
            <Switch
              data-action="officer-emotions"
              checked={on()}
              onChange={(checked) => void save(checked ? { emotions: true, visceralMode: true } : { emotions: false })}
            />
          </SettingsRowV2>
          <Show when={on()}>
            <SettingsRowV2
              title={language.t("officer.emotions.sensitivity.title")}
              description={
                <span data-slot="officer-sensitivity-points">
                  {AffectSensitivity.GRADES.map((grade) => `${grade} ${strengthText(AffectSensitivity.strengthOf(grade, shownSensitivity()))}`).join(" · ")}
                </span>
              }
              info={language.t("officer.emotions.sensitivity.more")}
            >
              <span class="flex w-56 items-center">
                <FeltSlider
                  action="officer-sensitivity"
                  knobs={sensitivityKnobs(shownSensitivity(), (grade) => grade)}
                  onDrag={(id, position) => setSensitivityDraft(sensitivityWith(id, position))}
                  onDrop={(id, position) => {
                    const next = sensitivityWith(id, position)
                    setSensitivityDraft(undefined)
                    void save({ sensitivity: next })
                  }}
                />
              </span>
            </SettingsRowV2>
            <SettingsRowV2
              title={language.t("officer.emotions.caps.title")}
              description={language.t("officer.emotions.caps.description")}
            >
              <Switch
                data-action="officer-emotion-caps"
                checked={caps()}
                onChange={(checked) => void save({ emotionVoice: checked ? "caps" : "text" })}
              />
            </SettingsRowV2>
            <SettingsRowV2
              title={language.t("officer.emotions.introspection.title")}
              description={
                <span class="flex flex-col gap-0.5">
                  <span>{language.t("officer.emotions.introspection.description", { name: name() })}</span>
                  <Show when={introspecting() && !novaGarb.can("classify")}>
                    <span data-slot="officer-emotions-introspection-off" class="text-v2-state-fg-warning">
                      {language.t("officer.emotions.introspection.unavailable")}
                    </span>
                  </Show>
                </span>
              }
              info={language.t("officer.emotions.introspection.more")}
            >
              <Switch
                data-action="officer-emotions-introspection"
                checked={introspecting()}
                onChange={(checked) => void save({ introspection: checked })}
              />
            </SettingsRowV2>
          </Show>
        </SettingsListV2>
      </div>
      <div class="settings-v2-section" data-section="emotional-state">
        <h3 class="settings-v2-section-title inline-flex items-center gap-1.5">
          {language.t("officer.emotions.state.title", { name: name() })}
          <SettingsExplainV2 label={language.t("officer.emotions.state.title", { name: name() })}>
            <div data-slot="emotional-state-help" class="flex max-h-[min(60vh,28rem)] max-w-[24rem] flex-col gap-1.5 overflow-y-auto pr-1 text-[12px] leading-4">
              <For each={STATE_HELP}>
                {(key) => <p>{language.t(`officer.emotions.help.${key}`)}</p>}
              </For>
            </div>
          </SettingsExplainV2>
        </h3>
        <Show when={!on() && (affect()?.felt.length ?? 0) > 0}>
          <p class="mb-2 text-[12px] text-v2-text-text-muted">{language.t("officer.emotions.state.paused")}</p>
        </Show>
        <div class="mb-2">
          <SettingsListV2>
            <SettingsRowV2
              title={language.t("officer.emotions.closed.title")}
              description={language.t("officer.emotions.closed.description", { name: name() })}
            >
              <Switch
                data-action="officer-emotions-closed"
                checked={affect()?.closed === true}
                onChange={(checked) => closeFeelings(checked)}
              />
            </SettingsRowV2>
          </SettingsListV2>
        </div>
        <EmotionalState affect={affect()} onForget={forget} onForgetAll={forgetAll} onSet={setLevel} />
        <details data-slot="officer-emotions-add" class="mt-3 rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-2">
          <summary class="cursor-pointer select-none text-[13px] text-v2-text-text-base">{language.t("officer.emotions.add")}</summary>
          <div class="pt-2">
            <EmotionStir
              advanced={expertise.atLeast("advanced")}
              on={on()}
              onExcite={stir}
              entries={dictionary()}
              sensitivity={sensitivity()}
            />
          </div>
        </details>
      </div>
    </div>
  )
}
