import { For, Show, type Component } from "solid-js"
import { useLanguage } from "@/context/language"
import type { ShellStatus } from "@/utils/fs-api"
import { SettingsRowV2 } from "./parts/row"
import { SettingsExplainV2 } from "./explain"
import type { BashPlan, ConfinementReason, Enclosure, JailPostureWire } from "@novaclaw/core/agent-jail"


import {
  confinementState,
  UNPROBED_ON_THIS_PLATFORM,
  type ConfinementState,
  type ShellStatusWithJail,
} from "./confinement-state"

export {
  BACKENDED_PLATFORMS,
  confinementState,
  UNPROBED_ON_THIS_PLATFORM,
  type ConfinementState,
  type ReportedPosture,
  type ShellStatusWithJail,
} from "./confinement-state"



export const ConfinementRows: Component<{
  status?: ShellStatusWithJail
  loading?: boolean
}> = (props) => {
  const language = useLanguage()
  const state = () => confinementState(props.status)
  const displayKind = () => (props.loading && !props.status ? "checking" : state().kind)
  const posture = () => {
    const value = state()
    return "jail" in value ? value.jail : undefined
  }
  const platform = () => {
    const value = state()
    const raw = "platform" in value ? value.platform : ""
    if (raw === "win32") return language.t("settings.confinement.platform.win32")
    if (raw === "darwin") return language.t("settings.confinement.platform.darwin")
    if (raw === "linux") return language.t("settings.confinement.platform.linux")
    return raw
  }
  const backendLabel = () => {
    const kind = posture()?.kind
    return kind ? language.t(`settings.confinement.backend.${kind}`) : ""
  }

  const enclosureKind = (): Enclosure["kind"] => props.status?.enclosure?.kind ?? "unknown"
  const enclosureEvidence = () =>
    props.status?.enclosure?.evidence ?? language.t("settings.confinement.probe.unreported")

  const probeDetail = () => {
    if (displayKind() === "checking") return language.t("settings.confinement.probe.checking")
    const value = posture()
    if (!value) return language.t("settings.confinement.probe.unreported")
    if (!value.probeCommand) return language.t("settings.confinement.probe.none", { platform: platform() })
    const outcome =
      value.probeExit !== undefined
        ? language.t("settings.confinement.probe.exit", { code: String(value.probeExit) })
        : value.probeError
          ? language.t("settings.confinement.probe.error", { detail: value.probeError })
          : language.t("settings.confinement.probe.noOutcome")
    return `${value.probeCommand} — ${outcome}`
  }

  return (
    <>
      {/*
          ONE row, not five. This section used to carry ~5 800 characters across five rows, two of
          which rendered `<span />` as their control — prose wearing a settings row's clothes.
          Nothing here is a setting, because the core does not implement OS confinement: the plan
          is a `set-up-isolation` RECIPE, and the Windows/macOS backends are v0.3. So this states
          the fact, names what protects the user meanwhile, and stops.

          It stays at Normal level deliberately: it is a safety-relevant fact about the user's own
          machine, and the anti-obscurantist principle says a lay person must be able to find it.
        */}
        <SettingsRowV2
          title={language.t("settings.confinement.title")}
          description={
            <>
              {language.t(`settings.confinement.reason.${displayKind()}`, {
                platform: platform(),
                backend: backendLabel(),
              })}
              {/* ⚠️ `meanwhile` is 455 characters and used to sit RIGHT HERE, inline, under every
                  visit — the owner quoted this exact row as the example of copy "cluttering our
                  UI". The state in force still leads (principle 12(d)); the four-sentence account
                  of what protects you meanwhile is one hover or tap away. */}
              <SettingsExplainV2 label={language.t("settings.confinement.title")}>
                {language.t("settings.confinement.meanwhile")}
              </SettingsExplainV2>
            </>
          }
        >
          <span data-slot="settings-confinement-verdict" class="text-[13px] text-v2-text-text-muted">
            {language.t(`settings.confinement.verdict.${displayKind()}`)}
          </span>
        </SettingsRowV2>

        {/*
          The OTHER half of "how boxed in is this?" — what already encloses NovaClaw, as opposed to
          what NovaClaw can put around a command. Two different questions with different answers, and
          merging them would force one of the two to be wrong (`agent-jail.ts` → THE ENCLOSURE).

          ⚠️ `unknown` is rendered as *"Not measured"*, never as "no". A boolean here would turn every
          host we cannot probe into "not in a container", which is a claim we have not earned — and on
          Windows, where there is no probe at all, it would be exactly the wrong one.
        */}
        <SettingsRowV2
          title={language.t("settings.confinement.enclosure.title")}
          description={
            <>
              {language.t("settings.confinement.enclosure.description")}{" "}
              {/* The EVIDENCE, verbatim, for the same reason the probe row exists below: a claim
                  about someone's machine that they cannot check is worth less than one they can. */}
              <span class="text-v2-text-text-faint">{enclosureEvidence()}</span>
            </>
          }
          info={language.t("settings.confinement.enclosure.description.more")}
        >
          <span data-slot="settings-confinement-enclosure" class="text-[13px] text-v2-text-text-muted">
            {language.t(`settings.confinement.enclosure.${enclosureKind()}`)}
          </span>
        </SettingsRowV2>

        {/* Advanced+: the evidence behind the verdict above. Kept because the line above is a
            CLAIM about the user's machine, and a claim with no way to check it is worth less. */}
        <SettingsRowV2
          minLevel="advanced"
          title={language.t("settings.confinement.probe.title")}
          description={
            <>
              {language.t("settings.confinement.probe.description")}
              <SettingsExplainV2 label={language.t("settings.confinement.probe.title")}>
                {language.t("settings.confinement.probe.description.more")}
              </SettingsExplainV2>
            </>
          }
        >
          <code
            data-slot="settings-confinement-probe"
            class="min-w-0 select-all truncate rounded bg-v2-background-bg-deep px-1.5 py-1 text-[12px] text-v2-text-text-muted"
            title={probeDetail()}
          >
            {probeDetail()}
        </code>
      </SettingsRowV2>
    </>
  )
}
