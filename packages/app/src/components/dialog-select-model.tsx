import { Popover as Kobalte } from "@kobalte/core/popover"
import { useNavigate } from "@solidjs/router"
import { type Accessor, Component, ComponentProps, createMemo, JSX, onMount, Show, ValidComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { useLocal } from "@/context/local"
import { useServer, type ServerConnection } from "@/context/server"
import { providerProbe, type ProbeResult } from "@/utils/fs-api"
import { useDialog } from "@novaclaw/ui/context/dialog"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { Icon as IconV2 } from "@novaclaw/ui/v2/icon"
import { IconButtonV2 } from "@novaclaw/ui/v2/icon-button-v2"
import { Tag } from "@novaclaw/ui/tag"
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@novaclaw/ui/v2/dialog-v2"
import { List } from "@novaclaw/ui/list"
import { TooltipV2 } from "@novaclaw/ui/v2/tooltip-v2"
import { ModelTooltip } from "./model-tooltip"
import { useLanguage } from "@/context/language"
import { decode64 } from "@/utils/base64"
import { modelCost } from "@/utils/model-catalog"

const isFree = (provider: string, cost: { input: number } | undefined) =>
  provider === "novaclaw" && (!cost || cost.input === 0)

const [probeCache, setProbeCache] = createStore<Record<string, ProbeResult | "probing">>({})
const probeKey = (providerID: string, modelID: string) => `${providerID}:${modelID}`
const PROBE_CAP = 16

const probeResult = (providerID: string, modelID: string): ProbeResult | undefined => {
  const entry = probeCache[probeKey(providerID, modelID)]
  return typeof entry === "object" ? entry : undefined
}

type ModelState = ReturnType<typeof useLocal>["model"]

function openAddModel(
  dialog: ReturnType<typeof useDialog>,
  http: ServerConnection.HttpBase | undefined,
  directory: Accessor<string | undefined>,
  navigate: (path: string) => void,
) {
  const dir = directory()
  if (http && dir) {
    void import("./settings-v2/dialog-new-model").then((x) => {
      dialog.show(() => <x.DialogNewModel http={http} directory={dir} />)
    })
    return
  }
  navigate("/models")
}

const ModelList: Component<{
  provider?: string
  class?: string
  onSelect: () => void
  action?: JSX.Element
  model?: ModelState
}> = (props) => {
  const local = useLocal()
  const server = useServer()
  const model = props.model ?? local.model
  const language = useLanguage()

  const models = createMemo(() =>
    model
      .list()
      .filter((m) => model.visible({ modelID: m.id, providerID: m.provider.id }))
      .filter((m) => m.lora === undefined)
      .filter((m) => (props.provider ? m.provider.id === props.provider : true)),
  )

  onMount(() => {
    const http = server.current?.http
    const dir = decode64(local.slug())
    if (!http || !dir) return
    const unprobed = models().filter((m) => probeCache[probeKey(m.provider.id, m.id)] === undefined)
    for (const item of unprobed.slice(0, PROBE_CAP)) {
      const id = probeKey(item.provider.id, item.id)
      setProbeCache(id, "probing")
      void providerProbe(http, { directory: dir, providerID: item.provider.id, modelID: item.id })
        .then((result) => setProbeCache(id, result))
        .catch(() => setProbeCache(id, { status: "error" }))
    }
  })

  const officerName = () =>
    local.agent.current()?.name?.trim() || language.t("dialog.model.override.officer")
  const followOfficer = () => {
    model.set(undefined)
    props.onSelect()
  }

  return (
    <>
      <Show when={model.overridden?.()}>
        <div class="px-3 pt-2">
          <ButtonV2
            variant="ghost"
            size="small"
            class="w-full justify-start text-left"
            data-slot="model-override-follow"
            onClick={followOfficer}
          >
            {language.t("dialog.model.override.follow", {
              officer: officerName(),
              model: model.officer?.()?.name ?? model.override()?.modelID ?? "",
            })}
          </ButtonV2>
        </div>
      </Show>
    <List
      class={`flex-1 px-3 min-h-0 [&_[data-slot=list-scroll]]:flex-1 [&_[data-slot=list-scroll]]:min-h-0 ${props.class ?? ""}`}
      search={{ placeholder: language.t("dialog.model.search.placeholder"), autofocus: true, action: props.action }}
      emptyMessage={language.t("dialog.model.empty")}
      key={(x) => `${x.provider.id}:${x.id}`}
      items={models}
      current={model.current()}
      filterKeys={["provider.name", "name", "id"]}
      sortBy={(a, b) => a.name.localeCompare(b.name)}
      itemWrapper={(item, node) => {
        const window = () => probeResult(item.provider.id, item.id)?.window
        const tooltipModel = () => {
          const honored = window()
          return honored === undefined ? item : { ...item, limit: { ...item.limit, context: honored } }
        }
        return (
          <TooltipV2
            class="w-full"
            placement="right-start"
            gutter={12}
            openDelay={0}
            value={
              <ModelTooltip
                model={tooltipModel()}
                latest={item.latest}
                free={isFree(item.provider.id, modelCost(item))}
                measured={window() !== undefined}
              />
            }
          >
            {node}
          </TooltipV2>
        )
      }}
      onSelect={(x) => {
        model.set(x ? { modelID: x.id, providerID: x.provider.id } : undefined, {
          recent: true,
        })
        props.onSelect()
      }}
    >
      {(i) => {
        const probe = () => probeResult(i.provider.id, i.id)
        const window = () => (probe()?.status === "ok" ? probe()?.window : undefined)
        const stale = () => {
          const status = probe()?.status
          return status === "unreachable" || status === "model-missing"
        }
        const context = () => window() ?? i.limit?.context
        return (
          <div class="w-full flex items-center gap-x-2 text-13-regular" classList={{ "opacity-50": stale() }}>
            <span class="truncate">{i.name}</span>
            <Show when={isFree(i.provider.id, modelCost(i))}>
              <Tag>{language.t("model.tag.free")}</Tag>
            </Show>
            <Show when={i.latest}>
              <Tag>{language.t("model.tag.latest")}</Tag>
            </Show>
            <Show when={context()}>
              {(value) => (
                <Tag
                  class="ml-auto shrink-0"
                  data-measured={window() === undefined ? "false" : "true"}
                  classList={{ "opacity-60": window() === undefined }}
                >
                  {`${Math.round(value() / 1024)}k`}
                </Tag>
              )}
            </Show>
          </div>
        )
      }}
    </List>
    </>
  )
}

type ModelSelectorTriggerProps = Omit<ComponentProps<typeof Kobalte.Trigger>, "as" | "ref">
type Dismiss = "escape" | "outside" | "select" | "manage" | "provider"

export function ModelSelectorPopover(props: {
  provider?: string
  model?: ModelState
  children?: JSX.Element
  triggerAs?: ValidComponent
  triggerProps?: ModelSelectorTriggerProps
  onClose?: (cause: "escape" | "select") => void
}) {
  const [store, setStore] = createStore<{
    open: boolean
    dismiss: Dismiss | null
  }>({
    open: false,
    dismiss: null,
  })
  const dialog = useDialog()
  const local = useLocal()
  const server = useServer()
  const navigate = useNavigate()
  const directory = () => decode64(local.slug())

  const close = (dismiss: Dismiss) => {
    setStore("dismiss", dismiss)
    setStore("open", false)
  }

  const handleManage = () => {
    close("manage")
    navigate("/models")
  }

  const handleConnectProvider = () => {
    close("provider")
    openAddModel(dialog, server.current?.http, directory, navigate)
  }
  const noModels = () => (props.model ?? local.model).list().length === 0
  const language = useLanguage()

  return (
    <Kobalte
      open={store.open}
      onOpenChange={(next) => {
        if (next && noModels()) {
          handleConnectProvider()
          return
        }
        if (next) setStore("dismiss", null)
        setStore("open", next)
      }}
      modal={false}
      placement="top-start"
      gutter={4}
    >
      <Kobalte.Trigger as={props.triggerAs ?? "div"} {...props.triggerProps}>
        {props.children}
      </Kobalte.Trigger>
      <Kobalte.Portal>
        <Kobalte.Content
          class="w-72 h-80 flex flex-col p-2 rounded-md border border-border-base bg-surface-raised-stronger-non-alpha shadow-md z-50 outline-none overflow-hidden"
          onEscapeKeyDown={(event) => {
            close("escape")
            event.preventDefault()
            event.stopPropagation()
          }}
          onPointerDownOutside={() => close("outside")}
          onFocusOutside={() => close("outside")}
          onCloseAutoFocus={(event) => {
            const dismiss = store.dismiss
            if (dismiss === "outside") event.preventDefault()
            if (dismiss === "escape" || dismiss === "select") {
              event.preventDefault()
              props.onClose?.(dismiss)
            }
            setStore("dismiss", null)
          }}
        >
          <Kobalte.Title class="sr-only">{language.t("dialog.model.select.title")}</Kobalte.Title>
          <ModelList
            provider={props.provider}
            model={props.model}
            onSelect={() => close("select")}
            class="p-1"
            action={
              <div class="flex items-center gap-1">
                <TooltipV2 placement="top" value={language.t("command.provider.connect")}>
                  <IconButtonV2
                    icon={<IconV2 name="plus-small" size="large" />}
                    variant="ghost-muted"
                    class="size-6"
                    aria-label={language.t("command.provider.connect")}
                    onClick={handleConnectProvider}
                  />
                </TooltipV2>
                <TooltipV2 placement="top" value={language.t("dialog.model.manage")}>
                  <IconButtonV2
                    icon={<IconV2 name="sliders" size="large" />}
                    variant="ghost-muted"
                    class="size-6"
                    aria-label={language.t("dialog.model.manage")}
                    onClick={handleManage}
                  />
                </TooltipV2>
              </div>
            }
          />
        </Kobalte.Content>
      </Kobalte.Portal>
    </Kobalte>
  )
}

export const DialogSelectModel: Component<{ provider?: string; model?: ModelState }> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const local = useLocal()
  const server = useServer()
  const navigate = useNavigate()
  const directory = () => decode64(local.slug())

  const provider = () => {
    openAddModel(dialog, server.current?.http, directory, navigate)
  }

  onMount(() => {
    if ((props.model ?? local.model).list().length > 0) return
    dialog.close()
    openAddModel(dialog, server.current?.http, directory, navigate)
  })

  const manage = () => {
    dialog.close()
    navigate("/models")
  }

  return (
    <Dialog size="large">
      <DialogHeader>
        <DialogTitle>{language.t("dialog.model.select.title")}</DialogTitle>
        <ButtonV2 class="h-7 -my-1 mr-2 text-14-medium" icon="plus-small" tabIndex={-1} onClick={provider}>
          {language.t("command.provider.connect")}
        </ButtonV2>
      </DialogHeader>
      <DialogBody>
        <ModelList provider={props.provider} model={props.model} onSelect={() => dialog.close()} />
        <ButtonV2 variant="ghost" class="ml-3 mt-5 mb-6 text-text-base self-start" onClick={manage}>
          {language.t("dialog.model.manage")}
        </ButtonV2>
      </DialogBody>
    </Dialog>
  )
}
