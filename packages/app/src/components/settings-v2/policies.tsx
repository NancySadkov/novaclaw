import { For, Show, createMemo, createResource, createSignal, type Component } from "solid-js"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { authorText } from "@/apps/author-text"
import { useGlobal } from "@/context/global"
import { useLanguage, type TranslationKey } from "@/context/language"
import { useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { policyState, type InstalledPolicy } from "@/utils/policy-api"
import { reportedWrite } from "@/utils/config-write"
import { showToast } from "@/utils/toast"
import type { ServerConnection } from "@/context/server"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"
import { SettingsExplainV2 } from "./explain"
import { scopedDirectory } from "@/utils/routing-directory"


const Value: Component<{ children: string }> = (props) => (
  <span class="text-[13px] text-v2-text-text-muted">{props.children}</span>
)

const Muted: Component<{ children: unknown }> = (props) => (
  <span class="text-[12px] leading-4 text-v2-text-text-faint">{props.children as never}</span>
)

const idList = (ids: readonly string[]) => ids.map((id) => authorText(id, 64) || "?").join(", ")

export const SettingsPoliciesSection: Component = () => {
  const language = useLanguage()
  const server = useServer()
  const global = useGlobal()
  const sync = useServerSync()

  const connection = createMemo(() => server.current ?? global.servers.list()[0])
  const directory = createMemo(() => scopedDirectory(sync().data.path))
  const source = createMemo(() => {
    const http = connection()?.http
    const dir = directory()
    return http && dir ? { http, dir } : undefined
  })

  const [state, { refetch }] = createResource(source, async (value) => {
    try {
      return await policyState(value.http, value.dir)
    } catch {
      return undefined
    }
  })

  const [toggleError, setToggleError] = createSignal<string | undefined>(undefined)
  const installed = createMemo(() => state()?.installed ?? [])
  const off = createMemo(() => installed().filter((entry) => !entry.enabled).length)
  const requested = createMemo(() => new Set(state()?.requested ?? []))

  const inForce = createMemo(() => {
    if (installed().length === 0) return language.t("policies.inForce.none")
    if (off() === 0) return language.t("policies.inForce.all", { count: installed().length })
    return language.t("policies.inForce.some", { count: installed().length, off: off() })
  })

  const toggle = async (id: string, enabled: boolean) => {
    const saved = await reportedWrite(
      () => sync().updateConfig({ tool_policy: { [id]: { enabled } } } as never),
      (error) => {
        setToggleError(`${language.t("policies.toggle.failed", { id: authorText(id, 64) || id })} ${error}`)
        showToast({
          variant: "error",
          title: language.t("policies.toggle.failed", { id: authorText(id, 64) || id }),
          description: error,
        })
      },
    )
    if (!saved.ok) return
    setToggleError(undefined)
    void refetch()
  }

  const describe = (entry: InstalledPolicy) => {
    const sentence = authorText(entry.describe, 240)
    const parts = [
      sentence === "" ? "" : language.t("policies.row.describes", { describe: sentence }),
      entry.enabled ? "" : language.t("policies.row.off"),
      requested().has(entry.id) ? language.t("policies.row.requestedHere") : "",
    ]
    return parts.filter((part) => part !== "").join(" ")
  }

  const scopeMore = (entry: InstalledPolicy) =>
    [
      entry.alwaysOn ? language.t("policies.row.everywhere") : language.t("policies.row.optIn"),
      entry.safetyCritical ? language.t("policies.row.safetyCritical") : language.t("policies.row.advisory"),
    ].join(" ")

  return (
    <Show when={state()}>
      {(resolved) => (
        <div class="settings-v2-section" data-component="settings-policies">
          <h3 class="settings-v2-section-title">{language.t("policies.section")}</h3>

          <SettingsListV2>
            {/* 🔴 The fact FIRST, before any switch — principle 12(d). */}
            <SettingsRowV2
              title={language.t("policies.inForce.title")}
              description={
                <>
                  {inForce()}
                  <SettingsExplainV2 label={language.t("policies.inForce.title")}>
                    {language.t("policies.hint")}
                  </SettingsExplainV2>
                </>
              }
            >
              <Value>{String(resolved().installed.length)}</Value>
            </SettingsRowV2>

            <For each={resolved().installed}>
              {(entry) => (
                <SettingsRowV2
                  title={authorText(entry.id, 64) || entry.id}
                  description={
                    <>
                      {describe(entry)}
                      <SettingsExplainV2 label={authorText(entry.id, 64) || entry.id}>
                        {scopeMore(entry)}
                      </SettingsExplainV2>
                    </>
                  }
                >
                  <div data-action="settings-policy-toggle" data-policy={entry.id}>
                    <Switch checked={entry.enabled} onChange={(checked) => void toggle(entry.id, checked)} />
                  </div>
                </SettingsRowV2>
              )}
            </For>

            {/* 🗑️ THE FOLDER'S OWN REQUEST stood here: what this folder's `novaclaw.json` asked for,
                shown even when it asked for nothing, plus a row each for a requested-but-not-installed
                policy and a requested-but-switched-off one — separate rows because the two ask for
                opposite fixes. It went with the mechanism (owner, 2026-09-16), and it was the last
                live reader of the `policies.folder.*` copy: the typechecker found it the moment those
                keys were deleted, because the key union is derived from the dictionary. */}
          </SettingsListV2>

          {/* 🔴 The switch's own failure, on screen and next to the switch. A control that springs
              back is a control that refused, and a refusal with no sentence is indistinguishable
              from a dead one. */}
          <Show when={toggleError()}>
            <span
              class="text-[12px] leading-4 break-all"
              style={{ color: "var(--v2-state-danger-text, #ef4444)" }}
              data-slot="settings-policy-toggle-error"
            >
              {toggleError()}
            </span>
          </Show>

          {/* 🗑️ `<FolderPoliciesEditor>` stood here: the folder's own policy list, made writable
              through `POST /api/project` touching only its `policies` section, with a preview and a
              receipt naming the file. The law it kept in front of the control was that a folder may
              only ever ADD a guard, never remove one. Both the route and the declaration are retired
              (owner, 2026-09-16), so the installed list above is the whole answer: a policy runs
              because it is installed and switched on, and nothing else can ask for one. */}
        </div>
      )}
    </Show>
  )
}

