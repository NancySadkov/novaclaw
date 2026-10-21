import { type Component, createMemo, createSignal, For, Show } from "solid-js"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { createSettledResource } from "@/utils/settled-resource"
import { fetchUsage } from "@/utils/usage-api"

const WINDOWS = [7, 30, 90] as const

type Window = (typeof WINDOWS)[number] | undefined

const number = (value: number) => Math.round(value).toLocaleString()

const money = (value: number) => `$${value.toFixed(2)}`

export const SettingsUsageV2: Component = () => {
  const language = useLanguage()
  const server = useServer()
  const [window, setWindow] = createSignal<Window>(undefined)

  const [summary] = createSettledResource(
    () => {
      const http = server.current?.http
      return http ? { http, days: window() } : undefined
    },
    (input) => fetchUsage(input.http, { days: input.days }),
  )

  const models = createMemo(() =>
    Object.entries(summary()?.modelUsage ?? {}).sort(([, a], [, b]) => b.cost - a.cost || b.messages - a.messages),
  )
  const tools = createMemo(() =>
    Object.entries(summary()?.toolUsage ?? {})
      .sort(([, a], [, b]) => b - a)
      .slice(0, 12),
  )
  const empty = createMemo(() => !summary.failed && summary() !== undefined && summary()!.totalSessions === 0)

  return (
    <>
      <div class="settings-v2-tab-header">
        <h2 class="settings-v2-tab-title">{language.t("settings.usage.title")}</h2>
      </div>

      <div class="settings-v2-tab-body">
        <p class="settings-v2-field-description">{language.t("settings.usage.description")}</p>

        <div class="flex flex-wrap items-center gap-2" data-slot="usage-windows">
          <For each={[undefined, ...WINDOWS] as Window[]}>
            {(value) => (
              <button
                type="button"
                data-slot="usage-window"
                data-active={window() === value ? "" : undefined}
                class="rounded-md border border-v2-border-border-muted px-2 py-1 text-[12px] data-active:border-v2-border-border-base data-active:text-v2-text-text-base text-v2-text-text-muted"
                onClick={() => setWindow(value)}
              >
                {value === undefined
                  ? language.t("settings.usage.window.all")
                  : language.t("settings.usage.window.days", { days: String(value) })}
              </button>
            )}
          </For>
        </div>

        <Show when={summary.failed}>
          {/* Ruling 2 — an unavailable subsystem NAMES itself instead of rendering empty. */}
          <p class="settings-v2-field-description" data-slot="usage-unreachable">
            {language.t("settings.usage.unreachable")}
          </p>
        </Show>

        <Show when={empty()}>
          <p class="settings-v2-field-description" data-slot="usage-empty">
            {language.t("settings.usage.empty")}
          </p>
        </Show>

        <Show when={!summary.failed && !empty() && summary()}>
          {(data) => (
            <>
              <div class="settings-v2-section" data-slot="usage-totals">
                <h3 class="settings-v2-section-title">{language.t("settings.usage.totals")}</h3>
                <ul class="flex flex-col gap-1 text-[12px]">
                  <For
                    each={
                      [
                        ["settings.usage.sessions", number(data().totalSessions)],
                        ["settings.usage.messages", number(data().totalMessages)],
                        ["settings.usage.cost", money(data().totalCost)],
                        ["settings.usage.costPerDay", money(data().costPerDay)],
                        ["settings.usage.tokensIn", number(data().totalTokens.input)],
                        ["settings.usage.tokensOut", number(data().totalTokens.output)],
                        ["settings.usage.cacheRead", number(data().totalTokens.cache.read)],
                        ["settings.usage.tokensPerSession", number(data().tokensPerSession)],
                      ] as const
                    }
                  >
                    {([key, value]) => (
                      <li class="flex justify-between gap-4" data-slot="usage-row">
                        <span class="text-v2-text-text-muted">{language.t(key)}</span>
                        <span class="text-v2-text-text-base tabular-nums">{value}</span>
                      </li>
                    )}
                  </For>
                </ul>
              </div>

              <Show when={models().length > 0}>
                <div class="settings-v2-section" data-slot="usage-models">
                  <h3 class="settings-v2-section-title">{language.t("settings.usage.byModel")}</h3>
                  <ul class="flex flex-col gap-1 text-[12px]">
                    <For each={models()}>
                      {([id, usage]) => (
                        <li class="flex justify-between gap-4" data-slot="usage-model">
                          <span class="text-v2-text-text-muted break-all">{id}</span>
                          <span class="text-v2-text-text-base tabular-nums whitespace-nowrap">
                            {money(usage.cost)} · {number(usage.messages)}
                          </span>
                        </li>
                      )}
                    </For>
                  </ul>
                </div>
              </Show>

              <Show when={tools().length > 0}>
                <div class="settings-v2-section" data-slot="usage-tools">
                  <h3 class="settings-v2-section-title">{language.t("settings.usage.byTool")}</h3>
                  <ul class="flex flex-col gap-1 text-[12px]">
                    <For each={tools()}>
                      {([name, count]) => (
                        <li class="flex justify-between gap-4" data-slot="usage-tool">
                          <span class="text-v2-text-text-muted break-all">{name}</span>
                          <span class="text-v2-text-text-base tabular-nums">{number(count)}</span>
                        </li>
                      )}
                    </For>
                  </ul>
                </div>
              </Show>
            </>
          )}
        </Show>
      </div>
    </>
  )
}
