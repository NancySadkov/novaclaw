import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { type Component, Show, createMemo, createResource } from "solid-js"
import { showToast } from "@/utils/toast"
import { useLanguage } from "@/context/language"
import { useServerSync } from "@/context/server-sync"
import { useGlobal } from "@/context/global"
import { useServer } from "@/context/server"
import { shellStatus } from "@/utils/fs-api"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"
import { effectOf, showsUnsetWarning, withEffect, type PermissionEffect, type PermissionRule } from "./computer-rules"
import { SettingsExplainV2 } from "./explain"


interface ComputerConfig {
  display?: string
  screenshotPath?: string
}

export const SettingsComputerV2: Component = () => {
  const language = useLanguage()
  const serverSync = useServerSync()
  const server = useServer()
  const global = useGlobal()
  const [shell] = createResource(
    () => server.current ?? global.servers.list()[0],
    (conn) => shellStatus(conn.http, { directory: serverSync().data.path?.directory ?? "" }).catch(() => undefined),
  )
  const isWindows = createMemo(() => (shell()?.platform ?? "").toLowerCase() === "win32")

  const config = createMemo(() => (serverSync().data.config?.computer ?? {}) as ComputerConfig)
  const rules = createMemo(() => (serverSync().data.config?.permissions ?? []) as PermissionRule[])

  const currentEffect = createMemo<PermissionEffect>(() => effectOf(rules()))

  const effectOptions = createMemo(() =>
    (["ask", "allow", "deny"] as const).map((value) => ({
      id: value,
      value,
      label: language.t(`settings.computer.permission.${value}` as never),
    })),
  )

  const save = async (patch: Record<string, unknown>, failed: string) => {
    try {
      await serverSync().updateConfig(patch as never)
    } catch (error) {
      showToast({ title: failed, description: error instanceof Error ? error.message : String(error) })
    }
  }

  const setEffect = async (effect: PermissionEffect) => {
    await save({ permissions: withEffect(rules(), effect) }, language.t("settings.computer.save.failed"))
  }

  const saveField = async (key: keyof ComputerConfig, raw: string) => {
    const value = raw.trim()
    if (value) return save({ computer: { [key]: value } }, language.t("settings.computer.save.failed"))
    try {
      await serverSync().removeConfig([["computer", key]])
    } catch (error) {
      showToast({
        title: language.t("settings.computer.save.failed"),
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return (
    <>
      <div class="settings-v2-tab-header">
        <h2 class="settings-v2-tab-title">{language.t("settings.computer.title")}</h2>
        <p class="settings-v2-tab-description">{language.t("settings.computer.description")}</p>
      </div>

      <SettingsListV2>
        {/*
          On Windows the display is not asked for AT ALL, because it is not used: `tool/computer.ts`
          binds by executable basename there and never reads it. Showing the box would tell a
          Windows user their capability is off for want of a value that would change nothing.
        */}
        <Show
          when={!isWindows()}
          fallback={
            <SettingsRowV2
              title={language.t("settings.computer.display.name")}
              description={
                <>
                  {language.t("settings.computer.windows.description")}
                  <SettingsExplainV2 label={language.t("settings.computer.display.name")}>
                    {language.t("settings.computer.windows.description.more")}
                  </SettingsExplainV2>
                </>
              }
            >
              <span class="text-[13px] text-v2-text-text-muted">{language.t("settings.computer.windows.value")}</span>
            </SettingsRowV2>
          }
        >
          <SettingsRowV2
            title={language.t("settings.computer.display.name")}
            description={
              <>
                {language.t("settings.computer.display.description")}
                <SettingsExplainV2 label={language.t("settings.computer.display.name")}>
                  {language.t("settings.computer.display.description.more")}
                </SettingsExplainV2>
              </>
            }
          >
            <TextInputV2
              appearance="large"
              class="!w-full self-stretch"
              spellcheck={false}
              autocomplete="off"
              value={config().display ?? ""}
              placeholder=":99"
              onChange={(event) => void saveField("display", event.currentTarget.value)}
            />
          </SettingsRowV2>
        </Show>

        {/* Advanced: it already works. A row with a correct default that asks anyway is the same
            defect as one that asks for a value you cannot know — it implies a decision is required
            when none is. ⚠️ The placeholder is resolved by the INSTANCE, so a Windows instance must
            not be shown a POSIX path as if it were the default. */}
        <SettingsRowV2
          minLevel="advanced"
          title={language.t("settings.computer.screenshot.name")}
          description={language.t("settings.computer.screenshot.description")}
        >
          <TextInputV2
            appearance="large"
            class="!w-full self-stretch"
            spellcheck={false}
            autocomplete="off"
            value={config().screenshotPath ?? ""}
            placeholder={isWindows() ? "%TEMP%\\novaclaw-computer.png" : "/tmp/novaclaw-computer.png"}
            onChange={(event) => void saveField("screenshotPath", event.currentTarget.value)}
          />
        </SettingsRowV2>

        <SettingsRowV2
          title={language.t("settings.computer.permission.name")}
          description={language.t("settings.computer.permission.description")}
        >
          <SelectV2
            appearance="inline"
            data-action="settings-computer-permission"
            options={effectOptions()}
            current={effectOptions().find((o) => o.value === currentEffect()) ?? effectOptions()[0]}
            placement="bottom-end"
            gutter={6}
            value={(o) => o.id}
            label={(o) => o.label}
            onSelect={(option) => {
              if (!option || option.value === currentEffect()) return
              void setEffect(option.value)
            }}
          />
        </SettingsRowV2>
      </SettingsListV2>

      {/* Ruling 2 — an unavailable subsystem names itself rather than rendering as if it were fine.
          With no display the tool declines every call, and saying so here is cheaper than letting
          someone discover it from a failed turn.

          🔴 …but NOT on Windows, where it was flatly false and contradicted the row above it on the
          same screen. `tool/computer.ts` binds a real desktop there by executable basename — `bind`
          refuses without `app` and never reads a display — and `resolveControlTarget` consults the
          session's `control_binding` FIRST, falling back to the instance display only as the SANDBOX
          default. So a Windows user with no display has working computer use, and was being told
          "computer use is off" two lines under "There is no display to set here".

          ⚠️ The generalizing rule is AGENTS.md design principle 12's: change the surrounding COPY
          with the control. The Windows row was added and the sentence beneath it kept describing the
          world before it. */}
      <Show when={showsUnsetWarning({ isWindows: isWindows(), display: config().display })}>
        <p class="settings-v2-field-description">{language.t("settings.computer.unset")}</p>
      </Show>
    </>
  )
}
