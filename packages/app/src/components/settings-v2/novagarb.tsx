import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { type Component, For, Show, createSignal } from "solid-js"
import { RequiresLevel } from "@/context/expertise"
import { useLanguage, type TranslationKey } from "@/context/language"
import { useServerSync } from "@/context/server-sync"
import { showToast } from "@/utils/toast"
import { NOVAGARB_KINDS, type NovaGarbKind, type NovaGarbStatus } from "@/utils/novagarb-api"
import { useNovaGarbStatus } from "@/utils/novagarb-status"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"
import { SettingsExplainV2 } from "./explain"

interface NovaGarbConfig {
  enabled?: boolean
  url?: string
  token?: string
}

const STATE_DOT: Record<NovaGarbStatus["state"], string> = {
  connected: "bg-v2-state-fg-success",
  unavailable: "bg-v2-state-fg-warning",
  off: "bg-v2-icon-icon-muted",
}

const KIND_LABEL: Record<NovaGarbKind, TranslationKey> = {
  image: "settings.novagarb.kind.image",
  edit: "settings.novagarb.kind.edit",
  video: "settings.novagarb.kind.video",
  music: "settings.novagarb.kind.music",
  sound: "settings.novagarb.kind.sound",
  speak: "settings.novagarb.kind.speak",
  transcribe: "settings.novagarb.kind.transcribe",
  describe: "settings.novagarb.kind.describe",
  "train-image": "settings.novagarb.kind.trainImage",
  "train-voice": "settings.novagarb.kind.trainVoice",
  "train-music": "settings.novagarb.kind.trainMusic",
  classify: "settings.novagarb.kind.classify",
}

export const SettingsNovaGarbV2: Component = () => {
  const language = useLanguage()
  const serverSync = useServerSync()
  const novaGarb = useNovaGarbStatus()
  const [checking, setChecking] = createSignal(false)

  const current = (): NovaGarbConfig => (serverSync().data.config as { novagarb?: NovaGarbConfig }).novagarb ?? {}
  const status = () => novaGarb.status()
  const state = (): NovaGarbStatus["state"] => status()?.state ?? (current().enabled ? "unavailable" : "off")

  const fail = (error: unknown) =>
    showToast({
      variant: "error",
      title: language.t("settings.novagarb.toast.failed"),
      description: error instanceof Error ? error.message : String(error),
    })

  async function persist(patch: Partial<NovaGarbConfig>) {
    await serverSync()
      .updateConfig({ novagarb: patch } as never)
      .then(() => novaGarb.check())
      .catch(fail)
  }

  const check = () => {
    setChecking(true)
    void novaGarb
      .check()
      .catch(fail)
      .finally(() => setChecking(false))
  }

  return (
    <>
      <div class="settings-v2-tab-header">
        <h2 class="settings-v2-tab-title">{language.t("settings.novagarb.title")}</h2>
        <p class="settings-v2-tab-description">{language.t("settings.novagarb.description")}</p>
      </div>

      <div class="settings-v2-tab-body">
        <SettingsListV2>
          <SettingsRowV2
            title={language.t("settings.novagarb.row.enabled.title")}
            description={language.t("settings.novagarb.row.enabled.description")}
            info={language.t("settings.novagarb.row.enabled.more")}
          >
            <Switch
              data-action="settings-novagarb-enabled"
              checked={current().enabled === true}
              onChange={(checked) => void persist({ enabled: checked })}
            />
          </SettingsRowV2>
          <SettingsRowV2
            title={
              <span class="inline-flex items-center gap-2">
                <span class={`shrink-0 size-1.5 rounded-full ${STATE_DOT[state()]}`} data-slot="settings-novagarb-dot" data-state={state()} />
                {language.t(`settings.novagarb.state.${state()}`)}
              </span>
            }
            description={
              <span data-slot="settings-novagarb-reason">
                {state() === "connected"
                  ? language.t("settings.novagarb.connected.detail", {
                      url: status()?.url ?? "",
                      version: status()?.version ?? "",
                    })
                  : (status()?.reason ?? language.t("settings.novagarb.state.off.detail"))}
              </span>
            }
          >
            <ButtonV2
              size="normal"
              variant="neutral"
              data-action="settings-novagarb-check"
              disabled={checking() || current().enabled !== true}
              onClick={check}
            >
              {language.t("settings.novagarb.check")}
            </ButtonV2>
          </SettingsRowV2>
        </SettingsListV2>

        <Show when={state() === "connected"}>
          <div class="settings-v2-section">
            <h3 class="settings-v2-section-title">{language.t("settings.novagarb.abilities.title")}</h3>
            <p class="settings-v2-field-description">{language.t("settings.novagarb.abilities.description")}</p>
            <SettingsListV2>
              <For each={NOVAGARB_KINDS}>
                {(kind) => {
                  const capability = () => status()?.capabilities[kind]
                  return (
                    <SettingsRowV2
                      title={
                        <span class="inline-flex items-center gap-2">
                          <span
                            class={`shrink-0 size-1.5 rounded-full ${capability()?.ready ? "bg-v2-state-fg-success" : "bg-v2-icon-icon-muted"}`}
                          />
                          {language.t(KIND_LABEL[kind])}
                        </span>
                      }
                      description={capability()?.ready ? undefined : (capability()?.reason ?? language.t("settings.novagarb.abilities.missing"))}
                    >
                      <span class="text-v2-text-text-muted" data-slot="settings-novagarb-ability" data-kind={kind} data-ready={capability()?.ready === true}>
                        {capability()?.ready ? language.t("settings.novagarb.abilities.ready") : language.t("settings.novagarb.abilities.notReady")}
                      </span>
                    </SettingsRowV2>
                  )
                }}
              </For>
            </SettingsListV2>
          </div>
        </Show>

        <RequiresLevel min="advanced">
        <div class="settings-v2-section">
          <h3 class="settings-v2-section-title">
            {language.t("settings.novagarb.remote.title")}
            <SettingsExplainV2 label={language.t("settings.novagarb.remote.title")}>
              {language.t("settings.novagarb.remote.description.more")}
            </SettingsExplainV2>
          </h3>
          <p class="settings-v2-field-description">{language.t("settings.novagarb.remote.description")}</p>
          <SettingsListV2>
            <SettingsRowV2
              title={language.t("settings.novagarb.row.url.title")}
              description={language.t("settings.novagarb.row.url.description")}
            >
              <TextInputV2
                type="text"
                appearance="large"
                class="!w-full self-stretch"
                value={current().url ?? ""}
                placeholder="http://192.168.1.20:7862"
                spellcheck={false}
                autocomplete="off"
                onChange={(event) => void persist({ url: event.currentTarget.value.trim() })}
              />
            </SettingsRowV2>
            <SettingsRowV2
              title={language.t("settings.novagarb.row.token.title")}
              description={language.t("settings.novagarb.row.token.description")}
            >
              <TextInputV2
                type="password"
                appearance="large"
                class="!w-full self-stretch"
                value={current().token ?? ""}
                spellcheck={false}
                autocomplete="off"
                onChange={(event) => void persist({ token: event.currentTarget.value.trim() })}
              />
            </SettingsRowV2>
          </SettingsListV2>
        </div>
        </RequiresLevel>
      </div>
    </>
  )
}
