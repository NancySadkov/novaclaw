import { AffectCatalog } from "@novaclaw/core/affect/catalog"
import { AffectDictionary } from "@novaclaw/core/affect/dictionary"
import { AffectSensitivity } from "@novaclaw/core/affect/sensitivity"
import { strengthText } from "./felt-scale"
import { AffectCodec } from "@novaclaw/core/affect/codec"
import { type Component, For, Show, createSignal } from "solid-js"
import { useLanguage } from "@/context/language"

export interface Felt {
  readonly emotion: string
  readonly name: string
  readonly icon: string
  readonly subject: string
  readonly intensity: number
  readonly phasic: number
  readonly tonic: number
  readonly fires?: number
  readonly latched?: boolean
  readonly locked?: boolean
  readonly sharpLocked?: boolean
  readonly lingeringLocked?: boolean
  readonly stings?: boolean
  readonly lingers?: boolean
  readonly tokens?: number
  readonly cap?: number
  readonly floor?: number
  readonly fade?: number
  readonly scale?: number
  readonly realTime?: boolean
  readonly perTrigger?: number
  readonly every?: number
  readonly interval?: number | null
  readonly halfLife?: number | null
  readonly grade?: AffectSensitivity.Grade
}

export interface Affect {
  readonly on: boolean
  readonly closed?: boolean
  readonly mood: string
  readonly felt: readonly Felt[]
}

export interface Excitement {
  readonly emotion: string
  readonly strength: number
  readonly subject?: string
  readonly template?: string
  readonly pulse?: string
  readonly reflex?: string
  readonly reflexAt?: number
  readonly dynamics?: Record<string, unknown>
  readonly grade?: AffectSensitivity.Grade
  readonly cap?: number
}

export interface EmotionSettings {
  readonly emotions?: boolean
  readonly visceralMode?: boolean
  readonly sensitivity?: AffectSensitivity.Sensitivity
  readonly emotionVoice?: "text" | "caps"
  readonly introspection?: boolean
}

export interface Tuning {
  readonly template: string
  readonly pulse: string
  readonly reflex: string
  readonly reflexAt: number
  readonly sharpTokens: number
  readonly linger: number
  readonly lingerSeconds: number
  readonly latched: boolean
  readonly threshold: number
  readonly gamma: number
  readonly triggerGain: number
  readonly minGap: number
  readonly timing: "model" | "real"
  readonly pattern: "steady" | "jitter" | "poisson"
}

export const tuningOf = (emotion: AffectCatalog.Emotion): Tuning => {
  const sharp = emotion.dynamics.layers.find((layer) => layer.phasic && layer.clock === "tokens")
  const linger = emotion.dynamics.layers.filter((layer) => !layer.phasic)
  const total = emotion.dynamics.layers.reduce((sum, layer) => sum + layer.weight, 0) || 1
  const lingerHalfLife = linger[0]?.halfLife ?? 100
  return {
    template: "",
    pulse: "",
    reflex: emotion.reflex ?? "",
    reflexAt: emotion.reflexAt,
    sharpTokens: sharp?.halfLife ?? 60,
    linger: Math.round((linger.reduce((sum, layer) => sum + layer.weight, 0) / total) * 100) / 100,
    lingerSeconds: Number.isFinite(lingerHalfLife) ? lingerHalfLife : 31_536_000,
    latched: linger.some((layer) => !Number.isFinite(layer.halfLife)),
    threshold: emotion.dynamics.threshold,
    gamma: emotion.dynamics.gamma,
    triggerGain: emotion.dynamics.triggerGain,
    minGap: emotion.dynamics.minGap,
    timing: emotion.dynamics.timing,
    pattern: emotion.dynamics.pattern,
  }
}

export const excitementOf = (input: {
  readonly emotion: AffectCatalog.Emotion
  readonly grade: AffectSensitivity.Grade
  readonly sensitivity: AffectSensitivity.Sensitivity
  readonly soothe: boolean
  readonly subject: string
  readonly tuning?: Tuning
  readonly entry?: AffectDictionary.Entry
}): Excitement => {
  const subject = input.subject.trim()
  const about = subject === "" ? {} : { subject }
  if (input.soothe) return { emotion: input.emotion.id, strength: -AffectSensitivity.strengthOf(input.grade, input.sensitivity), ...about }
  const graded = {
    emotion: input.emotion.id,
    strength: 0,
    grade: input.grade,
    ...about,
    ...(input.entry === undefined ? {} : { cap: input.entry.cap }),
  }
  const tuned = input.tuning
  if (tuned === undefined)
    return input.entry === undefined
      ? graded
      : { ...graded, dynamics: AffectDictionary.dynamicsOf(input.entry) as unknown as Record<string, unknown> }
  const strength = 0
  const base = tuningOf(input.emotion)
  const changedLayers =
    tuned.sharpTokens !== base.sharpTokens ||
    tuned.linger !== base.linger ||
    tuned.lingerSeconds !== base.lingerSeconds ||
    tuned.latched !== base.latched
  const dynamics: Record<string, unknown> = {
    ...(changedLayers
      ? {
          layers: [
            { weight: 1 - tuned.linger, halfLife: tuned.sharpTokens, clock: "tokens", phasic: true },
            ...(tuned.linger > 0
              ? [{ weight: tuned.linger, halfLife: tuned.latched ? "latched" : tuned.lingerSeconds, clock: "wall", phasic: false }]
              : []),
          ],
        }
      : {}),
    ...(tuned.threshold === base.threshold ? {} : { threshold: tuned.threshold }),
    ...(tuned.gamma === base.gamma ? {} : { gamma: tuned.gamma }),
    ...(tuned.triggerGain === base.triggerGain ? {} : { triggerGain: tuned.triggerGain }),
    ...(tuned.minGap === base.minGap ? {} : { minGap: tuned.minGap }),
    ...(tuned.timing === base.timing ? {} : { timing: tuned.timing }),
    ...(tuned.pattern === base.pattern ? {} : { pattern: tuned.pattern }),
  }
  return {
    ...graded,
    strength,
    ...(tuned.template.trim() === "" ? {} : { template: tuned.template.trim() }),
    ...(tuned.pulse.trim() === "" ? {} : { pulse: tuned.pulse.trim() }),
    ...(tuned.reflex.trim() === "" || tuned.reflex === base.reflex ? {} : { reflex: tuned.reflex.trim() }),
    ...(tuned.reflexAt === base.reflexAt ? {} : { reflexAt: tuned.reflexAt }),
    ...(Object.keys(dynamics).length === 0 ? {} : { dynamics }),
  }
}

export const customEmotionOf = (name: string): AffectCatalog.Emotion | undefined => {
  const id = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
  return id === "" ? undefined : AffectCatalog.resolve(id)
}

const FIELD =
  "w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1 text-[12px] text-v2-text-text-base"
const LABEL = "flex flex-col gap-0.5 text-[11px] text-v2-text-text-muted"
const GOLD = "#d4af37"
const VIOLET = "#8b5cf6"
const Segments = <T extends string>(props: {
  action: string
  options: readonly T[]
  current: T
  label: (option: T) => string
  onPick: (option: T) => void
}) => (
  <div data-action={props.action} role="radiogroup" class="flex overflow-hidden rounded-md border border-v2-border-border-base">
    <For each={props.options}>
      {(option) => (
        <button
          type="button"
          role="radio"
          data-option={option}
          aria-checked={props.current === option}
          class="min-w-0 flex-1 truncate px-1 py-1 text-[11px] text-v2-text-text-muted aria-checked:bg-v2-background-bg-layer-02 aria-checked:text-v2-text-text-base"
          onClick={() => props.onPick(option)}
        >
          {props.label(option)}
        </button>
      )}
    </For>
  </div>
)

const Toggle: Component<{ action: string; checked: boolean; label: string; onChange: (checked: boolean) => void }> = (props) => (
  <label class="flex items-center justify-between gap-2 py-1 text-[12px] text-v2-text-text-base">
    <span>{props.label}</span>
    <input
      data-action={props.action}
      type="checkbox"
      class="accent-[var(--v2-accent,#d4af37)]"
      checked={props.checked}
      onChange={(event) => props.onChange(event.currentTarget.checked)}
    />
  </label>
)

export const EmotionStir: Component<{
  advanced: boolean
  on: boolean
  onExcite: (excitement: Excitement) => Promise<boolean>
  onSent?: () => void
  entries?: readonly AffectDictionary.Entry[]
  sensitivity?: AffectSensitivity.Sensitivity
}> = (props) => {
  const language = useLanguage()
  const entries = () => props.entries ?? AffectDictionary.entries(undefined)
  const sensitivity = () => props.sensitivity ?? AffectSensitivity.DEFAULT
  const [emotion, setEmotion] = createSignal<AffectCatalog.Emotion>(AffectCatalog.byId("happy")!)
  const [custom, setCustom] = createSignal("")
  const [grade, setGrade] = createSignal<AffectSensitivity.Grade>("clear")
  const [soothe, setSoothe] = createSignal(false)
  const [subject, setSubject] = createSignal("")
  const [tuning, setTuning] = createSignal<Tuning>(tuningOf(AffectCatalog.byId("happy")!))
  const [tuned, setTuned] = createSignal(false)
  const chosen = () => customEmotionOf(custom()) ?? emotion()
  const entryOf = () => entries().find((entry) => entry.id === chosen().id)
  const pick = (next: AffectCatalog.Emotion) => {
    setCustom("")
    setEmotion(next)
    setTuning(tuningOf(next))
    setTuned(false)
  }
  const tune = <K extends keyof Tuning>(key: K, value: Tuning[K]) => {
    setTuned(true)
    setTuning((current) => ({ ...current, [key]: value }))
  }
  const send = () =>
    void props
      .onExcite(
        excitementOf({
          emotion: chosen(),
          grade: grade(),
          sensitivity: sensitivity(),
          soothe: soothe(),
          subject: subject(),
          ...(tuned() && props.advanced ? { tuning: tuning() } : {}),
          ...(entryOf() === undefined ? {} : { entry: entryOf()! }),
        }),
      )
      .then((felt) => {
        if (felt) props.onSent?.()
      })
  const number = (key: "sharpTokens" | "lingerSeconds" | "triggerGain" | "gamma" | "minGap", step: string, min: string) => (
    <input
      data-action={`prompt-excite-${key}`}
      type="number"
      min={min}
      step={step}
      class={FIELD}
      value={tuning()[key]}
      onChange={(event) => {
        const value = Number(event.currentTarget.value)
        if (Number.isFinite(value) && value > 0) tune(key, value)
      }}
    />
  )

  return (
    <div data-slot="excite-stir" class="flex flex-col">
      <div class="grid grid-cols-5 gap-0.5">
        <For each={entries()}>
          {(item) => (
            <button
              type="button"
              data-action="prompt-excite-pick"
              data-emotion={item.id}
              aria-pressed={custom().trim() === "" && emotion().id === item.id}
              title={AffectCatalog.resolve(item.id).urge || item.word}
              class="flex flex-col items-center gap-0.5 rounded-lg px-0.5 py-1 hover:bg-v2-background-bg-layer-01 aria-pressed:bg-v2-background-bg-layer-02 aria-pressed:ring-1 aria-pressed:ring-[#d4af37]"
              onClick={() => pick(AffectCatalog.resolve(item.id))}
            >
              <span class="text-[18px] leading-none">{item.icon}</span>
              <span class="text-[10px] leading-tight text-v2-text-text-muted">{item.name}</span>
            </button>
          )}
        </For>
      </div>
      <input
        data-action="prompt-excite-custom"
        class={`${FIELD} mt-1.5`}
        placeholder={language.t("prompt.excite.custom")}
        value={custom()}
        onInput={(event) => setCustom(event.currentTarget.value)}
      />
      <p data-slot="excite-urge" class="px-1 pt-1.5 text-[11px] leading-tight text-v2-text-text-faint">
        {chosen().urge || language.t("prompt.excite.customUrge")}
      </p>
      <div class="flex items-center gap-2 px-1 pt-2 text-[12px] text-v2-text-text-muted">
        <span>{language.t("prompt.excite.strength")}</span>
        <Segments
          action="prompt-excite-grade"
          options={AffectSensitivity.GRADES}
          current={grade()}
          label={(option) => option}
          onPick={setGrade}
        />
        <span data-slot="excite-level" class="ml-auto text-right tabular-nums" title={language.t("prompt.excite.grade.help")}>
          {`≈${strengthText(AffectSensitivity.strengthOf(grade(), sensitivity()))}`}
        </span>
      </div>
      <div class="flex items-center gap-2 px-1 pt-1.5">
        <input
          data-action="prompt-excite-subject"
          class={FIELD}
          placeholder={language.t("prompt.excite.subject")}
          value={subject()}
          onInput={(event) => setSubject(event.currentTarget.value)}
        />
        <label class="flex shrink-0 items-center gap-1 text-[11px] text-v2-text-text-muted" title={language.t("prompt.excite.soothe.more")}>
          <input
            data-action="prompt-excite-soothe"
            type="checkbox"
            checked={soothe()}
            onChange={(event) => setSoothe(event.currentTarget.checked)}
          />
          {language.t("prompt.excite.soothe")}
        </label>
      </div>
      <Show when={props.advanced}>
        <details data-slot="excite-tune" class="px-1 pt-2">
          <summary class="cursor-pointer text-[11px] text-v2-text-text-muted">{language.t("prompt.excite.tune")}</summary>
          <div class="flex flex-col gap-1.5 pt-1.5">
            <label class={LABEL}>
              {language.t("prompt.excite.template")}
              <textarea
                data-action="prompt-excite-template"
                rows="2"
                class={FIELD}
                placeholder={AffectCodec.TEMPLATE}
                value={tuning().template}
                onInput={(event) => tune("template", event.currentTarget.value)}
              />
            </label>
            <label class={LABEL}>
              {language.t("prompt.excite.pulse")}
              <input
                data-action="prompt-excite-pulse"
                class={FIELD}
                placeholder={AffectCodec.PULSE}
                value={tuning().pulse}
                onInput={(event) => tune("pulse", event.currentTarget.value)}
              />
            </label>
            <span class="text-[10px] leading-tight text-v2-text-text-faint">{AffectCodec.VARIABLES.join(" ")}</span>
            <label class={LABEL}>
              {language.t("prompt.excite.reflex")}
              <input
                data-action="prompt-excite-reflex"
                class={FIELD}
                placeholder={language.t("prompt.excite.reflex.placeholder")}
                value={tuning().reflex}
                onInput={(event) => tune("reflex", event.currentTarget.value)}
              />
            </label>
            <div class="grid grid-cols-2 gap-1.5">
              <label class={LABEL}>
                {language.t("prompt.excite.reflexAt")}
                <input
                  data-action="prompt-excite-reflexAt"
                  type="range"
                  min="0.1"
                  max="1"
                  step="0.05"
                  value={tuning().reflexAt}
                  onInput={(event) => tune("reflexAt", Number(event.currentTarget.value))}
                />
              </label>
              <label class={LABEL}>
                {language.t("prompt.excite.threshold")}
                <input
                  data-action="prompt-excite-threshold"
                  type="range"
                  min="0"
                  max="0.5"
                  step="0.01"
                  value={tuning().threshold}
                  onInput={(event) => tune("threshold", Number(event.currentTarget.value))}
                />
              </label>
              <label class={LABEL}>
                {language.t("prompt.excite.sharp")}
                {number("sharpTokens", "10", "1")}
              </label>
              <label class={LABEL}>
                {language.t("prompt.excite.linger")}
                <input
                  data-action="prompt-excite-linger"
                  type="range"
                  min="0"
                  max="0.9"
                  step="0.05"
                  value={tuning().linger}
                  onInput={(event) => tune("linger", Number(event.currentTarget.value))}
                />
              </label>
              <label class={LABEL}>
                {language.t("prompt.excite.lingerSeconds")}
                {number("lingerSeconds", "60", "1")}
              </label>
              <label class={LABEL}>
                {language.t("prompt.excite.gamma")}
                {number("gamma", "0.1", "0.1")}
              </label>
              <label class={LABEL}>
                {language.t("prompt.excite.triggerGain")}
                {number("triggerGain", "0.01", "0.01")}
              </label>
              <label class={LABEL}>
                {language.t("prompt.excite.minGap")}
                {number("minGap", "1", "1")}
              </label>
            </div>
            <Toggle
              action="prompt-excite-latched"
              checked={tuning().latched}
              label={language.t("prompt.excite.latched")}
              onChange={(checked) => tune("latched", checked)}
            />
            <label class={LABEL}>
              {language.t("prompt.excite.timing")}
              <Segments
                action="prompt-excite-timing"
                options={["model", "real"] as const}
                current={tuning().timing}
                label={(option) => language.t(`prompt.excite.timing.${option}`)}
                onPick={(option) => tune("timing", option)}
              />
            </label>
            <label class={LABEL}>
              {language.t("prompt.excite.pattern")}
              <Segments
                action="prompt-excite-pattern"
                options={["steady", "jitter", "poisson"] as const}
                current={tuning().pattern}
                label={(option) => language.t(`prompt.excite.pattern.${option}`)}
                onPick={(option) => tune("pattern", option)}
              />
            </label>
          </div>
        </details>
      </Show>
      <button
        type="button"
        data-action="prompt-excite-send"
        disabled={!props.on}
        class="mt-2 rounded-md bg-[#d4af37] px-3 py-1.5 text-[12px] font-medium text-[#24123a] hover:brightness-110 active:scale-[.98] disabled:opacity-50"
        onClick={send}
      >
        {soothe() ? language.t("prompt.excite.sendSoothe") : language.t("prompt.excite.send")}
      </button>
    </div>
  )
}
