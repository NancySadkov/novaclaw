import { type Component, Show, createEffect, createSignal } from "solid-js"
import { CompactionPrompt } from "@novaclaw/core/session/compaction-prompt"
import { useLanguage } from "@/context/language"
import { SettingsListV2 } from "./parts/list"
import { SettingsNumberFieldV2 } from "./parts/number-field"
import { SettingsRowV2 } from "./parts/row"

export interface CompactionValues {
  readonly everyToolCalls?: number
  readonly prompt?: string
}

export const EVERY_TOOL_CALLS_MAX = 10_000

const PROMPT_FIELD =
  "min-h-48 w-full resize-y rounded-md border border-v2-border-border-base bg-v2-background-bg-base p-2 font-mono text-[12px] leading-5 text-v2-text-text-base"

export const CompactionFieldsV2: Component<{
  readonly own: () => CompactionValues | undefined
  readonly inherited: () => Required<CompactionValues>
  readonly inheritedFrom: "builtin" | "settings"
  readonly save: (next: CompactionValues) => Promise<unknown>
  readonly clear: (key: keyof CompactionValues) => Promise<unknown>
}> = (props) => {
  const language = useLanguage()
  const ownPrompt = () => props.own()?.prompt?.trim() || undefined
  const shownPrompt = () => ownPrompt() ?? props.inherited().prompt
  const [draft, setDraft] = createSignal(shownPrompt())
  createEffect(() => setDraft(shownPrompt()))
  const changed = () => draft().trim() !== shownPrompt().trim()
  const savePrompt = () => {
    const text = draft().trim()
    const inherit = text === "" || text === props.inherited().prompt.trim()
    return inherit ? props.clear("prompt") : props.save({ prompt: text })
  }
  const inheritedLabel = () =>
    language.t(props.inheritedFrom === "settings" ? "settings.compaction.fromSettings" : "settings.compaction.builtin")
  const resetLabel = () =>
    language.t(props.inheritedFrom === "settings" ? "settings.compaction.useSettings" : "settings.compaction.useBuiltin")

  return (
    <SettingsListV2>
      <SettingsRowV2
        title={language.t("settings.compaction.every.title")}
        description={language.t("settings.compaction.every.description")}
        info={language.t("settings.compaction.every.more")}
      >
        <div class="flex items-center gap-2">
          <SettingsNumberFieldV2
            class="settings-v2-context-input"
            value={() => props.own()?.everyToolCalls ?? props.inherited().everyToolCalls}
            onCommit={(everyToolCalls) => void props.save({ everyToolCalls })}
            min={0}
            max={EVERY_TOOL_CALLS_MAX}
            unit={language.t("settings.compaction.every.unit")}
            ariaLabel={language.t("settings.compaction.every.title")}
          />
          <Show when={props.inheritedFrom === "settings" && props.own()?.everyToolCalls !== undefined}>
            <button
              type="button"
              data-action="compaction-every-reset"
              class="text-[12px] text-v2-text-text-muted hover:text-v2-text-text-base"
              onClick={() => void props.clear("everyToolCalls")}
            >
              {resetLabel()}
            </button>
          </Show>
        </div>
      </SettingsRowV2>
      <div class="flex flex-col gap-2 px-3 py-3" data-section="compaction-prompt">
        <div class="flex items-baseline justify-between gap-3">
          <span class="text-[13px] text-v2-text-text-base">{language.t("settings.compaction.prompt.title")}</span>
          <span class="text-[11px] text-v2-text-text-faint">
            {ownPrompt() === undefined ? inheritedLabel() : language.t("settings.compaction.prompt.own")}
          </span>
        </div>
        <p class="text-[12px] text-v2-text-text-muted">{language.t("settings.compaction.prompt.description")}</p>
        <textarea
          data-action="compaction-prompt"
          class={PROMPT_FIELD}
          value={draft()}
          maxLength={20_000}
          spellcheck={false}
          aria-label={language.t("settings.compaction.prompt.title")}
          onInput={(event) => setDraft(event.currentTarget.value)}
        />
        <div class="flex items-center justify-end gap-2">
          <Show when={ownPrompt() !== undefined}>
            <button
              type="button"
              data-action="compaction-prompt-reset"
              class="rounded-md px-2 py-1 text-[12px] text-v2-text-text-muted hover:text-v2-text-text-base"
              onClick={() => void props.clear("prompt")}
            >
              {resetLabel()}
            </button>
          </Show>
          <button
            type="button"
            data-action="compaction-prompt-save"
            disabled={!changed()}
            class="rounded-md bg-v2-background-bg-layer-03 px-3 py-1 text-[12px] text-v2-text-text-accent disabled:opacity-40"
            onClick={() => void savePrompt()}
          >
            {language.t("settings.compaction.prompt.save")}
          </button>
        </div>
      </div>
    </SettingsListV2>
  )
}

export const BUILTIN: Required<CompactionValues> = { everyToolCalls: 0, prompt: CompactionPrompt.DEFAULT_PROMPT }
