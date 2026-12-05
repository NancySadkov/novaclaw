import { AffectDictionary } from "@novaclaw/core/affect/dictionary"
import { type Component, For, Show, createSignal } from "solid-js"
import { useLanguage } from "@/context/language"
import { useServerSync } from "@/context/server-sync"
import { showToast } from "@/utils/toast"
import { SettingsExplainV2 } from "./explain"
import { FeltSlider } from "./felt-slider"
import { halfLifeAt, halfLifePosition, halfLifeText } from "./felt-scale"
import { configOf, withAdded, withChange, withReset } from "./emotion-dictionary-config"

const FIELD =
  "rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-[12px] tabular-nums text-v2-text-text-base"

export const SettingsEmotionDictionaryV2: Component = () => {
  const language = useLanguage()
  const serverSync = useServerSync()
  const config = () => configOf((serverSync().data.config as { emotionDictionary?: unknown }).emotionDictionary)
  const entries = () => AffectDictionary.entries(config())
  const [drafts, setDrafts] = createSignal<Record<string, number>>({})
  const [word, setWord] = createSignal("")
  const [icon, setIcon] = createSignal("")
  const [problem, setProblem] = createSignal("")

  const persist = (next: AffectDictionary.Config) =>
    serverSync()
      .updateConfig({ emotionDictionary: next } as never)
      .catch((error: unknown) =>
        showToast({
          variant: "error",
          title: language.t("settings.emotions.failed"),
          description: error instanceof Error ? error.message : String(error),
        }),
      )
  const change = (entry: AffectDictionary.Entry, settings: AffectDictionary.Settings) => void persist(withChange(config(), entry, settings))
  const lifespanOf = (entry: AffectDictionary.Entry) => drafts()[entry.id] ?? entry.lifespan ?? Number.POSITIVE_INFINITY
  const add = () => {
    const next = withAdded(config(), word(), icon())
    if (next === undefined) return setProblem(language.t("settings.emotions.add.taken"))
    setProblem("")
    setWord("")
    setIcon("")
    void persist(next)
  }

  return (
    <>
      <div class="settings-v2-tab-header">
        <h2 class="settings-v2-tab-title">{language.t("settings.emotions.title")}</h2>
        <p class="settings-v2-tab-description">{language.t("settings.emotions.description")}</p>
      </div>
      <div class="settings-v2-tab-body">
        <div class="settings-v2-section">
          <h3 class="settings-v2-section-title">
            {language.t("settings.emotions.list.title")}
            <SettingsExplainV2 label={language.t("settings.emotions.list.title")}>{language.t("settings.emotions.list.more")}</SettingsExplainV2>
          </h3>
          <div data-slot="emotion-dictionary" class="flex flex-col gap-1">
            <div class="grid grid-cols-[minmax(8rem,1.2fr)_4.5rem_minmax(10rem,2fr)_5.5rem_4.5rem] items-center gap-2 px-2 text-[11px] text-v2-text-text-faint">
              <span>{language.t("settings.emotions.column.emotion")}</span>
              <span title={language.t("settings.emotions.column.cap.help")}>{language.t("settings.emotions.column.cap")}</span>
              <span title={language.t("settings.emotions.column.lifespan.help")}>{language.t("settings.emotions.column.lifespan")}</span>
              <span title={language.t("settings.emotions.column.decay.help")}>{language.t("settings.emotions.column.decay")}</span>
              <span />
            </div>
            <For each={entries()}>
              {(entry) => (
                <div
                  data-slot="emotion-entry"
                  data-emotion={entry.id}
                  data-builtin={entry.builtin ? "" : undefined}
                  class="grid grid-cols-[minmax(8rem,1.2fr)_4.5rem_minmax(10rem,2fr)_5.5rem_4.5rem] items-center gap-2 rounded-md bg-v2-background-bg-layer-01 px-2 py-1.5"
                >
                  <span class="flex min-w-0 items-center gap-1.5 text-[13px] text-v2-text-text-base">
                    <span class="text-[16px] leading-none">{entry.icon}</span>
                    <span class="truncate" title={entry.word}>
                      {entry.name}
                    </span>
                  </span>
                  <input
                    data-action="emotion-entry-cap"
                    type="number"
                    min="0"
                    max="1"
                    step="0.05"
                    class={`${FIELD} w-full`}
                    value={entry.cap}
                    onChange={(event) => {
                      const value = Number(event.currentTarget.value)
                      if (Number.isFinite(value)) change(entry, { cap: Math.max(0, Math.min(1, value)) })
                    }}
                  />
                  <span class="flex min-w-0 items-center gap-2">
                    <FeltSlider
                      action={`emotion-entry-lifespan-${entry.id}`}
                      knobs={[
                        {
                          id: "lifespan",
                          kind: "value",
                          position: halfLifePosition(lifespanOf(entry)),
                          label: language.t("settings.emotions.column.lifespan"),
                          valueText: halfLifeText(lifespanOf(entry)),
                        },
                      ]}
                      onDrag={(_, position) => setDrafts((current) => ({ ...current, [entry.id]: halfLifeAt(position) }))}
                      onDrop={(_, position) => {
                        const seconds = halfLifeAt(position)
                        setDrafts((current) => {
                          const { [entry.id]: _drop, ...rest } = current
                          return rest
                        })
                        change(entry, { lifespan: Number.isFinite(seconds) ? Math.round(seconds) : null })
                      }}
                    />
                    <span data-slot="emotion-entry-lifespan" class="w-20 shrink-0 text-right text-[11px] tabular-nums text-[#d4af37]">
                      {halfLifeText(lifespanOf(entry))}
                    </span>
                  </span>
                  <input
                    data-action="emotion-entry-decay"
                    type="number"
                    min="1"
                    step="10"
                    class={`${FIELD} w-full`}
                    value={entry.decay}
                    onChange={(event) => {
                      const value = Number(event.currentTarget.value)
                      if (Number.isFinite(value) && value >= 1) change(entry, { decay: Math.round(value) })
                    }}
                  />
                  <span class="text-right">
                    <Show when={!entry.builtin || entry.changed}>
                      <button
                        type="button"
                        data-action={entry.builtin ? "emotion-entry-reset" : "emotion-entry-remove"}
                        class="rounded px-1.5 py-0.5 text-[11px] text-v2-text-text-muted hover:bg-v2-background-bg-layer-03"
                        onClick={() => void persist(withReset(config(), entry))}
                      >
                        {language.t(entry.builtin ? "settings.emotions.reset" : "settings.emotions.remove")}
                      </button>
                    </Show>
                  </span>
                </div>
              )}
            </For>
          </div>
        </div>
        <div class="settings-v2-section">
          <h3 class="settings-v2-section-title">{language.t("settings.emotions.add.title")}</h3>
          <p class="settings-v2-field-description">{language.t("settings.emotions.add.description")}</p>
          <div class="flex flex-wrap items-center gap-2">
            <input
              data-action="emotion-add-icon"
              class={`${FIELD} w-14 text-center`}
              placeholder="✴️"
              value={icon()}
              onInput={(event) => setIcon(event.currentTarget.value)}
            />
            <input
              data-action="emotion-add-word"
              class={`${FIELD} min-w-0 flex-1`}
              placeholder={language.t("settings.emotions.add.placeholder")}
              value={word()}
              onInput={(event) => setWord(event.currentTarget.value)}
              onKeyDown={(event) => event.key === "Enter" && add()}
            />
            <button
              type="button"
              data-action="emotion-add"
              disabled={word().trim() === ""}
              class="rounded-md bg-[#d4af37] px-3 py-1 text-[12px] font-medium text-[#24123a] disabled:opacity-50"
              onClick={add}
            >
              {language.t("settings.emotions.add.button")}
            </button>
          </div>
          <Show when={problem() !== ""}>
            <p data-slot="emotion-add-problem" class="text-[12px] text-[#e5484d]">
              {problem()}
            </p>
          </Show>
        </div>
      </div>
    </>
  )
}
