import { createMemo, Show } from "solid-js"
import { A } from "@solidjs/router"
import { Icon } from "@novaclaw/ui/v2/icon"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { TooltipV2 } from "@novaclaw/ui/v2/tooltip-v2"
import { useLanguage } from "@/context/language"
import { selectedOption, type ComposerAgentControlState } from "./agent-option"
import { displayName as folderName } from "@/pages/layout/helpers"
import { AgentPortrait } from "@/components/agent-portrait"


export function ComposerAgentControl(props: { state: ComposerAgentControlState }) {
  const language = useLanguage()
  const current = () => selectedOption(props.state)
  const options = createMemo(() => [...props.state.options])
  const tooltip = () => language.t(props.state.working ? "prompt.agent.tooltip.working" : "prompt.agent.tooltip")

  return (
    <Show when={props.state.options.length > 0}>
      <Show
        when={props.state.readOnly}
        fallback={
          <TooltipV2 placement="top" gutter={4} value={tooltip()}>
            <div
              data-mode={props.state.unattended?.() ? "unattended" : undefined}
              class="flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] font-[440] leading-5 text-v2-text-text-faint hover:bg-v2-background-bg-layer-02"
            >
              <Show when={current()} fallback={<Icon name="user" class="size-3.5 shrink-0" />}>
                {(agent) => (
                  <AgentPortrait
                    id={agent().id}
                    name={agent().name}
                    avatar={agent().avatar}
                    class="size-4 text-[9px]"
                  />
                )}
              </Show>
              <SelectV2
                appearance="inline"
                data-action="prompt-agent"
                disabled={props.state.working}
                options={options()}
                current={current()}
                value={(option) => option.id}
                label={(option) => `${option.name}${option.ownScratch ? "" : ` · ${option.folder}`}`}
                class="max-w-[12rem]"
                valueClass="truncate text-v2-text-text-faint"
                onSelect={(option) => {
                  if (option) props.state.onSelect(option.id)
                }}
              >
                {(option) => (
                  <span class="flex min-w-0 items-center gap-2">
                    <AgentPortrait
                      id={option.id}
                      name={option.name}
                      avatar={option.avatar}
                      class="size-5 shrink-0 text-[10px]"
                    />
                    <span class="min-w-0 truncate">
                      {option.name}
                      {option.ownScratch ? "" : ` · ${option.folder}`}
                    </span>
                  </span>
                )}
              </SelectV2>
            </div>
          </TooltipV2>
        }
      >
        <div
          data-mode={props.state.unattended?.() ? "unattended" : undefined}
          class="flex h-7 items-center text-[13px] font-[440] leading-5 text-v2-text-text-faint"
        >
          {/* 🔴 **The name is BACK, and it supersedes the 2026-08-23 ruling that removed it.** That
              call — *"the prompt area doesn't really need to have the agent's name, since it is
              already in the tab title"* — was made when this chip was inert. Now it is the door to
              the colleague's configuration (owner, 2026-08-27), and a door needs a handle you can
              read: an unlabelled avatar that opens a settings dialog is a puzzle, which is the same
              objection that kept the label on HOME's selector all along. The tab title still names
              the colleague; this names what the CONTROL acts on, which is a different job. */}
          <TooltipV2 placement="top" gutter={4} value={tooltip()}>
            <button
              type="button"
              data-action={props.state.onOpenConfig ? "prompt-agent-config" : undefined}
              onClick={() => props.state.onOpenConfig?.()}
              class="flex h-7 items-center gap-1.5 rounded-md px-2 hover:bg-v2-background-bg-layer-02"
              classList={{ "cursor-pointer": !!props.state.onOpenConfig }}
            >
              <Show when={current()} fallback={<Icon name="user" class="size-3.5 shrink-0" />}>
                {(agent) => (
                  <AgentPortrait
                    id={agent().id}
                    name={agent().name}
                    avatar={agent().avatar}
                    class="size-4 text-[9px]"
                  />
                )}
              </Show>
              <span data-slot="prompt-agent-name" class="truncate">
                {current()?.name}
                {props.state.modeSuffix?.() ?? ""}
              </span>
            </button>
          </TooltipV2>
          {/* 🔴 **THE PROJECT, on screen the whole conversation** (owner, 2026-08-28). It used to live
              only inside Tune, three sections down, so "what is this colleague working on right now"
              cost a dialog open and a scroll — while this chip had the answer already resolved and
              showed nothing. A colleague's folder is part of its job, and the composer is the one
              surface that is never not visible. */}
          <Show when={current() && props.state.onPickProject}>
            <span aria-hidden="true" class="px-0.5 text-v2-text-text-faint">
              ·
            </span>
            <Show
              when={props.state.project}
              fallback={
                <Show
                  when={!props.state.projectState || props.state.projectState === "ready"}
                  fallback={
                    <span class="px-1 text-v2-text-text-faint" role="status">
                      {props.state.projectState === "failed"
                        ? "Project unavailable — reconnecting"
                        : "Loading project…"}
                    </span>
                  }
                >
                  <button
                    type="button"
                    data-action="prompt-agent-project"
                    class="max-w-[14rem] truncate rounded px-1 text-v2-text-text-faint hover:bg-v2-background-bg-layer-03 hover:text-v2-text-text-base"
                    title={current()!.ownScratch ? language.t("prompt.agent.project.own") : current()!.folder}
                    onClick={() => props.state.onPickProject?.()}
                  >
                    {current()!.ownScratch
                      ? language.t("prompt.agent.project.none")
                      : folderName({ worktree: current()!.folder })}
                  </button>
                </Show>
              }
            >
              {(project) => (
                <A
                  class="max-w-[14rem] truncate rounded px-1 text-v2-text-text-faint hover:bg-v2-background-bg-layer-03 hover:text-v2-text-text-base"
                  href={`/projects?project=${encodeURIComponent(project().id)}`}
                  title={`Open ${project().name} in Projects`}
                >
                  {project().name}
                </A>
              )}
            </Show>
          </Show>
        </div>
      </Show>
    </Show>
  )
}
