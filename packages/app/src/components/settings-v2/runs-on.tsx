import { type Component, Show, createSignal } from "solid-js"
import { useLocation, useNavigate } from "@solidjs/router"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import type { V2TrainRunsOnGetResponse } from "@novaclaw/sdk/v2/client"
import { useConfirm } from "@/components/dialog-confirm"
import type { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { createSettledResource } from "@/utils/settled-resource"
import { showToast } from "@/utils/toast"
import { SettingsRowV2 } from "./parts/row"
import { type RunsOnChoice, configureHref, currentChoice, runsOnChoices } from "./runs-on-choices"

type ServerCtx = ReturnType<ReturnType<typeof useGlobal>["ensureServerCtx"]>
type View = V2TrainRunsOnGetResponse

const tail = (ref: string) => ref.slice(ref.indexOf("/") + 1)

export const RunsOnRow: Component<{ ctx: ServerCtx; agent: string; agentName: string; model: string; asked: number; onChanged?: () => void }> = (
  props,
) => {
  const language = useLanguage()
  const confirm = useConfirm()
  const navigate = useNavigate()
  const location = useLocation()
  const t = language.t
  const [busy, setBusy] = createSignal(false)
  const [view, actions] = createSettledResource(
    () => `${props.model}#${props.asked}`,
    async (): Promise<View> => {
      const response = await props.ctx.sdk.client.v2.train.runsOn.get({ agentID: props.agent, model: props.model })
      if (response.error !== undefined || response.data === undefined)
        return { ok: false, error: String((response.error as { message?: string } | undefined)?.message ?? response.error) }
      return response.data
    },
  )
  const choices = () => {
    const current = view()
    return current === undefined ? [] : runsOnChoices(current, props.agent)
  }
  const label = (choice: RunsOnChoice) => {
    if (choice.kind === "base") return t("officer.train.runsOn.choice.base", { model: tail(choice.model) })
    if (choice.kind === "other") return t("officer.train.runsOn.choice.other", { model: tail(choice.model) })
    if (choice.kind === "served")
      return choice.owner === props.agent
        ? t("officer.train.runsOn.choice.own", { name: choice.name })
        : choice.ownerName === undefined
          ? t("officer.train.runsOn.choice.elsewhere", { name: choice.name })
          : t("officer.train.runsOn.choice.theirs", { owner: choice.ownerName, name: choice.name })
    return t("officer.train.runsOn.choice.kept", { adapter: choice.adapter })
  }
  const describe = () => {
    const current = view()
    if (current === undefined) return t("officer.train.runsOn.loading")
    if (!current.ok) return current.error ?? t("settings.pipeline.adapters.failed")
    const picked = currentChoice(choices(), current.current)
    if (picked === undefined || picked.kind === "other") return t("officer.train.runsOn.other", { name: props.agentName })
    if (picked.kind === "base") return t("officer.train.runsOn.base", { name: props.agentName })
    if (picked.kind === "served" && picked.owner !== undefined && picked.owner !== props.agent)
      return t("officer.train.runsOn.theirs", { name: props.agentName, owner: picked.ownerName ?? picked.owner })
    return t("officer.train.runsOn.lora", { name: props.agentName })
  }
  const pick = async (choice: RunsOnChoice) => {
    if (choice.kind === "other") return
    if (choice.kind === "served" && choice.owner !== props.agent) {
      const yes = await confirm({
        title: t("officer.train.runsOn.borrow.title", { name: props.agentName, lora: choice.name }),
        description:
          choice.ownerName === undefined
            ? t("officer.train.runsOn.borrow.elsewhere", { name: props.agentName })
            : t("officer.train.runsOn.borrow.description", { name: props.agentName, owner: choice.ownerName }),
        confirmLabel: t("officer.train.runsOn.borrow.action"),
      })
      if (!yes) return
    }
    if (choice.kind === "adapter") {
      const yes = await confirm({
        title: t("officer.train.runsOn.assign.title", { adapter: choice.adapter, name: props.agentName }),
        description: t("officer.train.runsOn.assign.description", { name: props.agentName }),
        confirmLabel: t("officer.train.runsOn.assign.action"),
      })
      if (!yes) return
    }
    setBusy(true)
    try {
      const use =
        choice.kind === "base" ? { kind: "base" as const } : choice.kind === "served" ? { kind: "served" as const, name: choice.name } : { kind: "adapter" as const, adapter: choice.adapter }
      const response = await props.ctx.sdk.client.v2.train.runsOn.set({ agentID: props.agent, model: props.model, use })
      if (response.error !== undefined || response.data === undefined || !response.data.ok)
        showToast({
          variant: "error",
          title: t("settings.lora.refused"),
          description: response.data?.error ?? String((response.error as { message?: string } | undefined)?.message ?? response.error),
        })
      else showToast({ variant: "success", icon: "circle-check", title: response.data.message ?? t("settings.lora.done") })
      props.onChanged?.()
      await actions.refetch()
    } finally {
      setBusy(false)
    }
  }
  return (
    <SettingsRowV2 title={t("settings.lora.runsOn")} description={describe()} info={t("officer.train.runsOn.more")}>
      <Show when={choices().length > 0} fallback={<span />}>
        <SelectV2<RunsOnChoice>
          appearance="inline"
          aria-label={t("settings.lora.runsOn")}
          data-slot="officer-train-runs-on"
          options={choices()}
          current={currentChoice(choices(), view()?.current)}
          value={(choice) => choice.key}
          label={label}
          placement="bottom-end"
          gutter={6}
          disabled={busy()}
          onSelect={(choice) => {
            if (choice && choice.key !== currentChoice(choices(), view()?.current)?.key) void pick(choice)
          }}
        />
      </Show>
      <Show when={view()?.current}>
        {(model) => (
          <ButtonV2
            data-action="officer-train-runs-on-configure"
            variant="neutral"
            title={t("officer.train.runsOn.configure.detail", { model: tail(model()) })}
            onClick={() => navigate(configureHref(model(), `${location.pathname}${location.search}`))}
          >
            {t("officer.train.runsOn.configure")}
          </ButtonV2>
        )}
      </Show>
    </SettingsRowV2>
  )
}
