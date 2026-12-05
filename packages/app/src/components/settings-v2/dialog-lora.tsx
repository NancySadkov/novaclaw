import { type Component, type JSX, Show, createSignal, onCleanup, onMount } from "solid-js"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { Switch } from "@novaclaw/ui/v2/switch-v2"
import type { V2TrainLoraGetResponse, V2TrainLoraLeverData } from "@novaclaw/sdk/v2/types"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { instanceFetchResponse } from "@/utils/instance-fetch"
import { saveFile } from "@/utils/save-file"
import { createSettledResource } from "@/utils/settled-resource"
import { showToast } from "@/utils/toast"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"

type ServerCtx = ReturnType<ReturnType<typeof useGlobal>["ensureServerCtx"]>
type Lora = NonNullable<V2TrainLoraGetResponse["lora"]>
type Lever = V2TrainLoraLeverData["body"]["lever"]

const REFRESH_MS = 15_000
const TRANSFER_MS = 60 * 60_000
const PACKAGE_EXTENSION = ".nova-lora.zip"

type Colleague = { readonly name: string; readonly agent: string; readonly agentName: string; readonly trained?: number }
type Loaded = { readonly ok: boolean; readonly message?: string; readonly error?: string }

export const LoraLevers: Component<{ ctx: ServerCtx; agent: string; agentName: string; model?: string; onPulled?: () => void; children?: JSX.Element }> = (props) => {
  const language = useLanguage()
  const server = useServer()
  const [view, actions] = createSettledResource(
    () => props.ctx,
    async (ctx) => {
      const response = await ctx.sdk.client.v2.train.lora.get({ agentID: props.agent })
      if (response.error !== undefined) throw new Error(String((response.error as { message?: string }).message ?? response.error))
      return response.data?.lora as Lora | undefined
    },
  )
  const [busy, setBusy] = createSignal(false)
  onMount(() => {
    const timer = setInterval(() => void actions.refetch(), REFRESH_MS)
    onCleanup(() => clearInterval(timer))
  })
  const [chosen, setChosen] = createSignal<string | undefined>()
  const [colleagues] = createSettledResource(
    () => (props.model === undefined ? undefined : { ctx: props.ctx, model: props.model }),
    async (input) => {
      const response = await input.ctx.sdk.client.v2.train.pipeline.adapters({ model: input.model })
      const listed = response.data?.ok === true ? (response.data.adapters ?? []) : []
      return listed.flatMap((adapter): Colleague[] =>
        adapter.agent === undefined || adapter.agent === props.agent
          ? []
          : [{ name: adapter.name, agent: adapter.agent, agentName: adapter.agentName ?? adapter.agent, ...(adapter.trained === undefined ? {} : { trained: adapter.trained }) }],
      )
    },
  )
  const [picked, setPicked] = createSignal<string | undefined>()
  let fileInput: HTMLInputElement | undefined

  const loaded = (outcome: Loaded) => {
    if (!outcome.ok) throw new Error(outcome.error ?? language.t("settings.lora.refused"))
    showToast({ variant: "success", icon: "circle-check", title: outcome.message ?? language.t("settings.lora.done") })
    props.onPulled?.()
    return actions.refetch()
  }
  const failed = (title: string) => (error: unknown) =>
    showToast({ variant: "error", title, description: error instanceof Error ? error.message : String(error) })

  const save = (adapter: string) => {
    const http = server.current?.http
    if (http === undefined) return
    setBusy(true)
    const filename = `${adapter}${PACKAGE_EXTENSION}`
    void instanceFetchResponse(http, { route: `api/train/lora/${encodeURIComponent(props.agent)}/export`, query: { adapter }, timeoutMs: TRANSFER_MS }, (response) => response.blob())
      .then((file) => {
        if (file.size === 0) throw new Error(language.t("settings.lora.save.empty"))
        saveFile(filename, file, "application/zip")
        showToast({ variant: "success", icon: "circle-check", title: language.t("settings.lora.save.done", { file: filename }) })
      })
      .catch(failed(language.t("settings.lora.save.failed")))
      .finally(() => setBusy(false))
  }

  const loadFile = (file: File) => {
    const http = server.current?.http
    if (http === undefined) return
    setBusy(true)
    void instanceFetchResponse(
      http,
      {
        method: "PUT",
        route: `api/train/lora/${encodeURIComponent(props.agent)}/import`,
        rawBody: file,
        headers: { "content-type": "application/zip" },
        timeoutMs: TRANSFER_MS,
      },
      (response) => response.json() as Promise<Loaded>,
    )
      .then(loaded)
      .catch(failed(language.t("settings.lora.load.failed")))
      .finally(() => {
        setBusy(false)
        if (fileInput !== undefined) fileInput.value = ""
      })
  }

  const pull = (lever: Lever) => {
    setBusy(true)
    void props.ctx.sdk.client.v2.train.lora
      .lever({ agentID: props.agent, lever })
      .then((response) => {
        const pulled = response.data
        if (response.error !== undefined || pulled === undefined || !pulled.ok)
          throw new Error(pulled?.error ?? String((response.error as { message?: string } | undefined)?.message ?? response.error))
        showToast({ variant: "success", icon: "circle-check", title: pulled.message ?? language.t("settings.lora.done") })
        props.onPulled?.()
        return actions.refetch()
      })
      .catch((error: unknown) =>
        showToast({ variant: "error", title: language.t("settings.lora.refused"), description: error instanceof Error ? error.message : String(error) }),
      )
      .finally(() => setBusy(false))
  }

  return (
    <div class="flex flex-col gap-4" data-slot="lora-levers" data-agent={props.agent}>
        <Show when={!view.loading} fallback={<p>{language.t("common.loading")}</p>}>
          <Show
            when={view()}
            fallback={<p class="text-sm text-v2-state-fg-danger">{language.t("settings.lora.none", { name: props.agentName })}</p>}
          >
            {(lora) => (
              <SettingsListV2>
                <SettingsRowV2 title={language.t("settings.lora.training")} description={language.t("settings.lora.training.detail")}>
                  <Switch checked={lora().training} disabled={busy()} onChange={(on) => pull({ kind: "training", on })} hideLabel>
                    {language.t("settings.lora.training")}
                  </Switch>
                </SettingsRowV2>
                <SettingsRowV2 title={language.t("settings.lora.fork")} description={language.t("settings.lora.fork.detail")}>
                  <Switch checked={lora().forked} disabled={busy()} onChange={(on) => pull({ kind: "fork", on })} hideLabel>
                    {language.t("settings.lora.fork")}
                  </Switch>
                </SettingsRowV2>
                <Show when={lora().candidate}>
                  {(candidate) => (
                    <SettingsRowV2 title={language.t("settings.lora.candidate")} description={candidate()}>
                      <ButtonV2 size="small" variant="gold" disabled={busy() || !lora().canRestore} onClick={() => pull({ kind: "promote" })}>
                        {language.t("settings.lora.promote")}
                      </ButtonV2>
                    </SettingsRowV2>
                  )}
                </Show>
                <SettingsRowV2
                  title={language.t("settings.lora.earlier")}
                  description={lora().canRestore ? language.t("settings.lora.earlier.detail") : language.t("settings.lora.earlier.cannot")}
                >
                  <div class="flex min-w-0 flex-wrap items-center justify-end gap-2">
                    <SelectV2<Lora["adapters"][number]>
                      appearance="inline"
                      aria-label={language.t("settings.lora.earlier")}
                      options={[...lora().adapters]}
                      current={lora().adapters.find((adapter) => adapter.name === (chosen() ?? lora().live)) ?? lora().adapters[0]}
                      value={(adapter) => adapter.name}
                      label={(adapter) => (adapter.coversTo === undefined ? adapter.name : `${adapter.name} · ${adapter.coversTo.slice(0, 10)}`)}
                      placement="bottom-end"
                      gutter={6}
                      onSelect={(adapter) => adapter && setChosen(adapter.name)}
                    />
                    <ButtonV2
                      size="small"
                      variant="neutral"
                      disabled={busy() || !lora().canRestore || chosen() === undefined || chosen() === lora().live}
                      onClick={() => {
                        const adapter = chosen()
                        if (adapter !== undefined) pull({ kind: "use", adapter })
                      }}
                    >
                      {language.t("settings.lora.serve")}
                    </ButtonV2>
                  </div>
                </SettingsRowV2>
                <SettingsRowV2
                  title={language.t("settings.lora.save")}
                  description={language.t("settings.lora.save.detail", { adapter: chosen() ?? lora().live ?? "" })}
                >
                  <ButtonV2
                    data-action="lora-save"
                    size="small"
                    variant="neutral"
                    disabled={busy() || (chosen() ?? lora().live) === undefined}
                    onClick={() => {
                      const adapter = chosen() ?? lora().live
                      if (adapter !== undefined) save(adapter)
                    }}
                  >
                    {language.t("settings.lora.save.action")}
                  </ButtonV2>
                </SettingsRowV2>
                <SettingsRowV2 title={language.t("settings.lora.load")} description={language.t("settings.lora.load.detail", { name: props.agentName })}>
                  <input
                    ref={(element) => (fileInput = element)}
                    type="file"
                    accept=".zip,application/zip"
                    class="hidden"
                    data-slot="lora-load-file"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0]
                      if (file !== undefined) loadFile(file)
                    }}
                  />
                  <ButtonV2 data-action="lora-load-file" size="small" variant="neutral" disabled={busy() || !lora().canRestore} onClick={() => fileInput?.click()}>
                    {language.t("settings.lora.load.action")}
                  </ButtonV2>
                </SettingsRowV2>
                <SettingsRowV2
                  title={language.t("settings.lora.adopt")}
                  description={
                    (colleagues() ?? []).length === 0
                      ? language.t("settings.lora.adopt.none")
                      : language.t("settings.lora.adopt.detail", { name: props.agentName })
                  }
                >
                  <Show when={(colleagues() ?? []).length > 0}>
                    <div class="flex min-w-0 flex-wrap items-center justify-end gap-2">
                      <SelectV2<Colleague>
                        appearance="inline"
                        aria-label={language.t("settings.lora.adopt")}
                        options={[...(colleagues() ?? [])]}
                        current={(colleagues() ?? []).find((each) => each.name === picked()) ?? (colleagues() ?? [])[0]}
                        value={(each) => each.name}
                        label={(each) => language.t("settings.lora.adopt.option", { name: each.agentName, adapter: each.name })}
                        placement="bottom-end"
                        gutter={6}
                        onSelect={(each) => each && setPicked(each.name)}
                      />
                      <ButtonV2
                        data-action="lora-adopt"
                        size="small"
                        variant="neutral"
                        disabled={busy() || !lora().canRestore}
                        onClick={() => {
                          const adapter = picked() ?? (colleagues() ?? [])[0]?.name
                          if (adapter !== undefined) pull({ kind: "load", adapter })
                        }}
                      >
                        {language.t("settings.lora.adopt.action")}
                      </ButtonV2>
                    </div>
                  </Show>
                </SettingsRowV2>
                <SettingsRowV2
                  title={language.t("settings.lora.reset")}
                  description={
                    lora().fallback === undefined
                      ? language.t("settings.lora.reset.unknown")
                      : language.t("settings.lora.reset.detail", { model: lora().fallback ?? "" })
                  }
                >
                  <ButtonV2 size="small" variant="neutral" disabled={busy() || lora().fallback === undefined || !lora().onLora} onClick={() => pull({ kind: "reset" })}>
                    {language.t("settings.lora.reset.action")}
                  </ButtonV2>
                </SettingsRowV2>
                <SettingsRowV2
                  title={language.t("settings.lora.bake")}
                  description={
                    lora().baked !== undefined
                      ? language.t("settings.lora.bake.done", { adapter: lora().baked ?? "" })
                      : lora().canBake
                        ? language.t("settings.lora.bake.detail")
                        : language.t("settings.lora.bake.cannot")
                  }
                >
                  <ButtonV2 size="small" variant="neutral" disabled={busy() || !lora().canBake || lora().live === undefined} onClick={() => pull({ kind: "bake" })}>
                    {language.t("settings.lora.bake.action")}
                  </ButtonV2>
                </SettingsRowV2>
                <SettingsRowV2 title={language.t("settings.lora.self")} description={language.t("settings.lora.self.detail", { name: props.agentName })}>
                  <Switch checked={lora().selfAccess} disabled={busy()} onChange={(on) => pull({ kind: "selfAccess", on })} hideLabel>
                    {language.t("settings.lora.self")}
                  </Switch>
                </SettingsRowV2>
                {props.children}
              </SettingsListV2>
            )}
          </Show>
        </Show>
    </div>
  )
}
