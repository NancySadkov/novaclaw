import {
  type Component,
  For,
  Index,
  type JSX,
  Match,
  Show,
  Switch,
  createMemo,
  createResource,
  createSignal,
  onCleanup,
} from "solid-js"
import { createStore, produce, unwrap } from "solid-js/store"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@novaclaw/ui/v2/dialog-v2"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { Switch as Toggle } from "@novaclaw/ui/v2/switch-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { TextareaV2 } from "@novaclaw/ui/v2/textarea-v2"
import { useConfirm } from "@/components/dialog-confirm"
import { useLanguage } from "@/context/language"
import { withNameVariables } from "./dataset-names"

export interface DatasetToolCall {
  type?: "function"
  function: { name: string; arguments: unknown }
}

export interface DatasetMessage {
  role: "user" | "assistant" | "tool"
  content: string | null
  reasoning_content?: string
  tool_calls?: DatasetToolCall[]
  [key: string]: unknown
}

export interface DatasetConversation {
  messages: DatasetMessage[]
  note?: string
  [key: string]: unknown
}

export interface DatasetTool {
  type: "function"
  function: { name: string; description?: string; parameters?: unknown }
}

export interface DatasetVariable {
  name: string
  value: string
  about?: string
}

const VISCERAL_FLAGS = [
  "calc",
  "touch",
  "emotion",
  "react",
  "feelings",
  "diary",
  "reminders",
  "messenger",
  "blockOperator",
  "sound",
] as const

export type VisceralFlag = (typeof VISCERAL_FLAGS)[number]

export interface DatasetVisceralLine {
  name: string
  params?: string[]
  example?: string[]
  about: string
}

export interface DatasetViscerals {
  builtin?: Partial<Record<VisceralFlag, boolean>> & { act?: string[] }
  custom?: DatasetVisceralLine[]
  tools?: DatasetVisceralLine[]
}

export interface DatasetDocument {
  format: string
  name?: string
  agent_name?: string
  user_name?: string
  description?: string
  system_prompt?: string
  variables?: DatasetVariable[]
  tools?: DatasetTool[]
  viscerals?: DatasetViscerals
  conversations?: DatasetConversation[]
  [key: string]: unknown
}

export interface DatasetOpened {
  readonly document: DatasetDocument
  readonly file?: string
  readonly convertedFrom?: string
  readonly agentName: string
  readonly userName: string
}

export interface DatasetSaved {
  readonly ok: boolean
  readonly file?: string
  readonly examples?: number
  readonly problem?: string
  readonly error?: string
}

export interface DatasetClient {
  readonly open: () => Promise<DatasetOpened>
  readonly save: (document: DatasetDocument) => Promise<DatasetSaved>
}

type Section = "identity" | "variables" | "viscerals" | "tools" | "conversations"
type SaveState =
  | { readonly kind: "saved" | "saving" | "unsaved" }
  | { readonly kind: "failed"; readonly detail: string }

const VARIABLE_NAME = /^[A-Z][A-Z0-9_]*$/
const VISCERAL_NAME = /^[a-z_]+$/
const BUILTINS = ["AGENTNAME", "USERNAME"] as const
const AUTOSAVE_MS = 1_500
const ROLES: readonly DatasetMessage["role"][] = ["user", "assistant", "tool"]

const rowsFor = (text: string | null | undefined, least = 2, most = 24) =>
  Math.min(most, Math.max(least, (text ?? "").split("\n").length + 1))

const argumentsObject = (raw: unknown): unknown => {
  if (typeof raw !== "string") return raw ?? {}
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

const jsonText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value ?? {}, null, 2))

const firstUserLine = (conversation: DatasetConversation) => {
  const first = conversation.messages.find((message) => message.role === "user")
  const text = (first?.content ?? "").trim()
  return text === "" ? undefined : text.split("\n")[0]!.slice(0, 140)
}

const Text: Component<{
  label: string
  value: string | null | undefined
  onInput: (value: string) => void
  slot: string
  placeholder?: string
  least?: number
  hint?: JSX.Element
}> = (props) => (
  <label class="dataset-editor-field" data-slot={props.slot}>
    <span class="dataset-editor-label">{props.label}</span>
    <TextareaV2
      value={props.value ?? ""}
      rows={rowsFor(props.value, props.least)}
      placeholder={props.placeholder}
      spellcheck={false}
      onInput={(event) => props.onInput(event.currentTarget.value)}
    />
    <Show when={props.hint}>
      <span class="dataset-editor-hint">{props.hint}</span>
    </Show>
  </label>
)

const JsonText: Component<{ label: string; value: unknown; onValid: (value: unknown) => void; slot: string }> = (
  props,
) => {
  const language = useLanguage()
  const [text, setText] = createSignal(jsonText(props.value))
  const [invalid, setInvalid] = createSignal(false)
  return (
    <label class="dataset-editor-field" data-slot={props.slot}>
      <span class="dataset-editor-label">{props.label}</span>
      <TextareaV2
        class="dataset-editor-code"
        value={text()}
        rows={rowsFor(text(), 2, 16)}
        spellcheck={false}
        invalid={invalid()}
        onInput={(event) => {
          const typed = event.currentTarget.value
          setText(typed)
          try {
            const parsed: unknown = JSON.parse(typed.trim() === "" ? "{}" : typed)
            setInvalid(false)
            props.onValid(parsed)
          } catch {
            setInvalid(true)
          }
        }}
      />
      <Show when={invalid()}>
        <span class="dataset-editor-hint" data-invalid="">
          {language.t("settings.dataset.json.invalid")}
        </span>
      </Show>
    </label>
  )
}

const blankTool = (): DatasetTool => ({
  type: "function",
  function: { name: "", description: "", parameters: { type: "object", properties: {} } },
})

const ToolCards: Component<{
  list: readonly DatasetTool[]
  change: (change: (tools: DatasetTool[]) => void) => void
  placeholder?: string
}> = (props) => {
  const language = useLanguage()
  const t = language.t
  const confirm = useConfirm()
  return (
    <>
      <Index each={props.list}>
        {(tool, index) => (
          <div class="dataset-editor-card" data-slot="dataset-tool">
            <div class="dataset-editor-row">
              <TextInputV2
                aria-label={t("settings.dataset.tool.name")}
                value={tool().function.name}
                placeholder={props.placeholder ?? "websearch"}
                onInput={(event) =>
                  props.change((tools) => void (tools[index]!.function.name = event.currentTarget.value.trim()))
                }
              />
              <ButtonV2
                variant="ghost-muted"
                size="small"
                data-action="dataset-tool-delete"
                onClick={async () => {
                  const yes = await confirm({
                    title: t("settings.dataset.tool.delete.title", { name: tool().function.name || "?" }),
                    description: t("settings.dataset.tool.delete.detail"),
                    confirmLabel: t("settings.dataset.delete"),
                  })
                  if (yes) props.change((tools) => void tools.splice(index, 1))
                }}
              >
                {t("settings.dataset.delete")}
              </ButtonV2>
            </div>
            <Text
              slot="dataset-tool-description"
              label={t("settings.dataset.tool.description")}
              value={tool().function.description}
              onInput={(value) => props.change((tools) => void (tools[index]!.function.description = value))}
            />
            <JsonText
              slot="dataset-tool-parameters"
              label={t("settings.dataset.tool.parameters")}
              value={tool().function.parameters ?? { type: "object", properties: {} }}
              onValid={(value) => props.change((tools) => void (tools[index]!.function.parameters = value))}
            />
          </div>
        )}
      </Index>
      <div>
        <ButtonV2
          variant="neutral"
          size="small"
          data-action="dataset-tool-add"
          onClick={() => props.change((tools) => void tools.push(blankTool()))}
        >
          {t("settings.dataset.tool.add")}
        </ButtonV2>
      </div>
    </>
  )
}

const VisceralCards: Component<{
  kind: "custom" | "tool"
  list: readonly DatasetVisceralLine[]
  change: (change: (list: DatasetVisceralLine[]) => void) => void
  placeholder: string
}> = (props) => {
  const language = useLanguage()
  const t = language.t
  return (
    <>
      <Index each={props.list}>
        {(line, index) => (
          <div class="dataset-editor-card" data-slot={`dataset-visceral-${props.kind}`}>
            <div class="dataset-editor-row">
              <TextInputV2
                aria-label={t("settings.dataset.visceral.name")}
                value={line().name}
                invalid={!VISCERAL_NAME.test(line().name)}
                placeholder={props.placeholder}
                onInput={(event) =>
                  props.change(
                    (list) =>
                      void (list[index]!.name = event.currentTarget.value.toLowerCase().replace(/[^a-z_]/g, "_")),
                  )
                }
              />
              <TextInputV2
                aria-label={t("settings.dataset.visceral.params")}
                value={(line().params ?? []).join(" ")}
                placeholder={props.kind === "tool" ? "<query> [limit=<integer>]" : "<what>"}
                onChange={(event) => {
                  const params = event.currentTarget.value.match(/\[[^[\]]+\]|<[^<>]+>/g) ?? []
                  props.change((list) => {
                    const item = list[index]!
                    if (params.length > 0) item.params = [...params]
                    else delete item.params
                  })
                }}
              />
              <ButtonV2
                variant="ghost-muted"
                size="small"
                data-action="dataset-visceral-delete"
                onClick={() => props.change((list) => void list.splice(index, 1))}
              >
                {t("settings.dataset.delete")}
              </ButtonV2>
            </div>
            <Text
              slot="dataset-visceral-about"
              label={t("settings.dataset.visceral.about")}
              value={line().about}
              onInput={(value) => props.change((list) => void (list[index]!.about = value))}
              hint={<code>{`~${[line().name || "name", ...(line().params ?? [])].join(" ")}~ ${line().about}`}</code>}
            />
          </div>
        )}
      </Index>
      <div>
        <ButtonV2
          variant="neutral"
          size="small"
          data-action={`dataset-visceral-${props.kind}-add`}
          onClick={() => props.change((list) => void list.push({ name: "", about: "" }))}
        >
          {t(props.kind === "tool" ? "settings.dataset.visceral.tool.add" : "settings.dataset.visceral.add")}
        </ButtonV2>
      </div>
    </>
  )
}

export const DialogDataset: Component<{
  agentName: string
  client: DatasetClient
  onSaved?: (saved: DatasetSaved) => void
}> = (props) => {
  const language = useLanguage()
  const t = language.t
  const confirm = useConfirm()
  const [doc, setDoc] = createStore<DatasetDocument>({ format: "" })
  const [opened] = createResource(async () => {
    const result = await props.client.open()
    setDoc(structuredClone(result.document))
    return result
  })
  const [section, setSection] = createSignal<Section>("conversations")
  const [picked, setPicked] = createSignal<number>()
  const [filter, setFilter] = createSignal("")
  const [state, setState] = createSignal<SaveState>({ kind: "saved" })
  const [file, setFile] = createSignal<string>()
  const [problem, setProblem] = createSignal<string>()
  let dirty = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let queue: Promise<void> = Promise.resolve()

  const save = () => {
    if (!dirty || opened() === undefined) return queue
    dirty = false
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    const snapshot = structuredClone(unwrap(doc))
    setState({ kind: "saving" })
    queue = queue.then(async () => {
      try {
        const saved = await props.client.save(snapshot)
        if (!saved.ok) {
          dirty = true
          setState({ kind: "failed", detail: saved.error ?? "" })
          return
        }
        setFile(saved.file)
        setProblem(saved.problem)
        if (!dirty) setState({ kind: "saved" })
        props.onSaved?.(saved)
      } catch (error) {
        dirty = true
        setState({ kind: "failed", detail: error instanceof Error ? error.message : String(error) })
      }
    })
    return queue
  }

  const edit = (change: (draft: DatasetDocument) => void) => {
    setDoc(produce(change))
    dirty = true
    setState({ kind: "unsaved" })
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => void save(), AUTOSAVE_MS)
  }

  onCleanup(() => void save())

  const conversations = () => doc.conversations ?? []
  const tools = () => doc.tools ?? []
  const variables = () => doc.variables ?? []
  const toolNames = createMemo(() =>
    tools()
      .map((tool) => tool.function.name)
      .filter((name) => name.trim() !== ""),
  )
  const agentName = () => doc.agent_name?.trim() || opened()?.agentName || props.agentName
  const userName = () => doc.user_name?.trim() || opened()?.userName || ""
  const shown = createMemo(() => {
    const needle = filter().trim().toLowerCase()
    return conversations()
      .map((conversation, index) => ({ conversation, index }))
      .filter(({ conversation }) => needle === "" || JSON.stringify(conversation).toLowerCase().includes(needle))
  })

  const addConversation = () => {
    edit((draft) => {
      draft.conversations = [
        ...(draft.conversations ?? []),
        {
          messages: [
            { role: "user", content: "" },
            { role: "assistant", content: "" },
          ],
        },
      ]
    })
    setPicked(conversations().length - 1)
  }

  const removeConversation = async (index: number) => {
    const yes = await confirm({
      title: t("settings.dataset.conversation.delete.title", { number: index + 1 }),
      description: firstUserLine(conversations()[index]!) ?? "",
      confirmLabel: t("settings.dataset.delete"),
    })
    if (!yes) return
    edit((draft) => {
      draft.conversations = (draft.conversations ?? []).filter((_, at) => at !== index)
    })
    setPicked(undefined)
  }

  const duplicateConversation = (index: number) => {
    edit((draft) => {
      const list = draft.conversations ?? []
      draft.conversations = [...list.slice(0, index + 1), structuredClone(unwrap(list[index]!)), ...list.slice(index + 1)]
    })
    setPicked(index + 1)
  }

  const editMessage = (conversation: number, message: number, change: (draft: DatasetMessage) => void) =>
    edit((draft) => change(draft.conversations![conversation]!.messages[message]!))

  const insertMessage = (conversation: number, after: number, role: DatasetMessage["role"]) =>
    edit((draft) => {
      const messages = draft.conversations![conversation]!.messages
      messages.splice(after + 1, 0, { role, content: "" })
    })

  const moveMessage = (conversation: number, message: number, by: -1 | 1) =>
    edit((draft) => {
      const messages = draft.conversations![conversation]!.messages
      const target = message + by
      if (target < 0 || target >= messages.length) return
      const [moved] = messages.splice(message, 1)
      messages.splice(target, 0, moved!)
    })

  const removeMessage = (conversation: number, message: number) =>
    edit((draft) => {
      draft.conversations![conversation]!.messages.splice(message, 1)
    })

  const editViscerals = (change: (viscerals: DatasetViscerals) => void) =>
    edit((draft) => change((draft.viscerals ??= {})))

  const startViscerals = () => editViscerals((viscerals) => void (viscerals.builtin ??= { calc: true }))

  const stopViscerals = async () => {
    const yes = await confirm({
      title: t("settings.dataset.viscerals.stop.title"),
      description: t("settings.dataset.viscerals.stop.detail"),
      confirmLabel: t("settings.dataset.viscerals.stop"),
    })
    if (!yes) return
    edit((draft) => void delete draft.viscerals)
  }

  const visceralCount = () => {
    const viscerals = doc.viscerals
    if (viscerals === undefined) return 0
    const flags = VISCERAL_FLAGS.filter((flag) => viscerals.builtin?.[flag] === true).length
    return flags + (viscerals.builtin?.act?.length ?? 0) + (viscerals.custom?.length ?? 0) + (viscerals.tools?.length ?? 0)
  }

  const templateNames = async () => {
    const names = { agent: doc.agent_name, user: doc.user_name }
    const snapshot = structuredClone(unwrap(doc))
    const parts = {
      system_prompt: snapshot.system_prompt,
      tools: snapshot.tools,
      viscerals: snapshot.viscerals,
      conversations: snapshot.conversations,
    }
    const result = withNameVariables(parts, names)
    if (result.count === 0) {
      setState({ kind: "failed", detail: t("settings.dataset.names.none") })
      return
    }
    const yes = await confirm({
      title: t("settings.dataset.names.title", { count: result.count }),
      description: t("settings.dataset.names.detail", {
        agent: names.agent?.trim() || "—",
        user: names.user?.trim() || "—",
      }),
      confirmLabel: t("settings.dataset.names.confirm"),
    })
    if (!yes) return
    edit((draft) => {
      if (result.value.system_prompt !== undefined) draft.system_prompt = result.value.system_prompt
      if (result.value.tools !== undefined) draft.tools = result.value.tools
      if (result.value.viscerals !== undefined) draft.viscerals = result.value.viscerals
      if (result.value.conversations !== undefined) draft.conversations = result.value.conversations
    })
  }

  const statusText = () => {
    const current = state()
    if (current.kind === "failed") return t("settings.dataset.state.failed", { detail: current.detail })
    return t(`settings.dataset.state.${current.kind}`)
  }

  const NAV: readonly { readonly id: Section; readonly label: () => string; readonly shown?: () => boolean }[] = [
    { id: "identity", label: () => t("settings.dataset.section.identity") },
    {
      id: "variables",
      label: () => t("settings.dataset.section.variables", { count: variables().length + BUILTINS.length }),
    },
    { id: "viscerals", label: () => t("settings.dataset.section.viscerals", { count: visceralCount() }) },
    {
      id: "tools",
      label: () => t("settings.dataset.section.tools", { count: tools().length }),
      shown: () => doc.viscerals === undefined || tools().length > 0,
    },
    {
      id: "conversations",
      label: () => t("settings.dataset.section.conversations", { count: conversations().length }),
    },
  ]

  return (
    <Dialog size="full">
      <DialogHeader>
        <DialogTitle>{t("settings.dataset.title", { name: props.agentName })}</DialogTitle>
      </DialogHeader>
      <DialogBody class="dataset-editor" data-component="dataset-editor">
        <Show
          when={!opened.error}
          fallback={<p data-slot="dataset-editor-error">{String(opened.error?.message ?? opened.error)}</p>}
        >
          <Show when={opened()} fallback={<p class="dataset-editor-hint">{t("settings.dataset.loading")}</p>}>
            {(current) => (
              <>
                <div class="dataset-editor-head">
                  <div class="dataset-editor-status" data-slot="dataset-editor-status" data-state={state().kind}>
                    <span>{statusText()}</span>
                    <span class="dataset-editor-file">
                      {file() ?? current().file ?? t("settings.dataset.file.new")}
                    </span>
                    <Show when={current().convertedFrom}>
                      {(from) => (
                        <span class="dataset-editor-hint">{t("settings.dataset.converted", { file: from() })}</span>
                      )}
                    </Show>
                    <Show when={problem()}>
                      {(detail) => (
                        <span class="dataset-editor-problem" data-slot="dataset-editor-problem">
                          {t("settings.dataset.problem", { detail: detail() })}
                        </span>
                      )}
                    </Show>
                  </div>
                  <nav class="dataset-editor-nav" role="tablist">
                    <For each={NAV.filter((item) => item.shown?.() ?? true)}>
                      {(item) => (
                        <button
                          type="button"
                          role="tab"
                          class="dataset-editor-tab"
                          data-action={`dataset-section-${item.id}`}
                          aria-selected={section() === item.id}
                          onClick={() => {
                            setSection(item.id)
                            if (item.id === "conversations") setPicked(undefined)
                          }}
                        >
                          {item.label()}
                        </button>
                      )}
                    </For>
                  </nav>
                </div>

                <Switch>
                  <Match when={section() === "identity"}>
                    <div class="dataset-editor-pane" data-slot="dataset-identity">
                      <p class="dataset-editor-hint">{t("settings.dataset.identity.about")}</p>
                      <div class="dataset-editor-pair">
                        <label class="dataset-editor-field">
                          <span class="dataset-editor-label">{t("settings.dataset.agentName")}</span>
                          <TextInputV2
                            data-slot="dataset-agent-name"
                            value={doc.agent_name ?? ""}
                            placeholder={current().agentName}
                            onInput={(event) => edit((draft) => void (draft.agent_name = event.currentTarget.value))}
                          />
                        </label>
                        <label class="dataset-editor-field">
                          <span class="dataset-editor-label">{t("settings.dataset.userName")}</span>
                          <TextInputV2
                            data-slot="dataset-user-name"
                            value={doc.user_name ?? ""}
                            placeholder={current().userName}
                            onInput={(event) => edit((draft) => void (draft.user_name = event.currentTarget.value))}
                          />
                        </label>
                      </div>
                      <div>
                        <ButtonV2
                          variant="neutral"
                          size="small"
                          data-action="dataset-names-to-variables"
                          disabled={!(doc.agent_name?.trim() || doc.user_name?.trim())}
                          onClick={() => void templateNames()}
                        >
                          {t("settings.dataset.names.action")}
                        </ButtonV2>
                      </div>
                      <Text
                        slot="dataset-description"
                        label={t("settings.dataset.description")}
                        value={doc.description}
                        least={2}
                        onInput={(value) => edit((draft) => void (draft.description = value))}
                      />
                      <Text
                        slot="dataset-system-prompt"
                        label={t("settings.dataset.systemPrompt")}
                        value={doc.system_prompt}
                        least={8}
                        hint={t("settings.dataset.systemPrompt.hint")}
                        onInput={(value) => edit((draft) => void (draft.system_prompt = value))}
                      />
                    </div>
                  </Match>

                  <Match when={section() === "variables"}>
                    <div class="dataset-editor-pane" data-slot="dataset-variables">
                      <p class="dataset-editor-hint">{t("settings.dataset.variables.about")}</p>
                      <div class="dataset-editor-card" data-slot="dataset-variable-builtin">
                        <code>#&lt;AGENTNAME&gt;</code>
                        <span>{agentName()}</span>
                        <code>#&lt;USERNAME&gt;</code>
                        <span>{userName()}</span>
                        <span class="dataset-editor-hint">{t("settings.dataset.variables.builtin")}</span>
                      </div>
                      <Index each={variables()}>
                        {(variable, index) => {
                          const bad = () =>
                            !VARIABLE_NAME.test(variable().name) ||
                            (BUILTINS as readonly string[]).includes(variable().name)
                          return (
                            <div class="dataset-editor-card" data-slot="dataset-variable">
                              <div class="dataset-editor-row">
                                <TextInputV2
                                  aria-label={t("settings.dataset.variable.name")}
                                  value={variable().name}
                                  invalid={bad()}
                                  placeholder="PET_NAME"
                                  onInput={(event) =>
                                    edit(
                                      (draft) =>
                                        void (draft.variables![index]!.name = event.currentTarget.value
                                          .toUpperCase()
                                          .replace(/[^A-Z0-9_]/g, "_")),
                                    )
                                  }
                                />
                                <ButtonV2
                                  variant="ghost-muted"
                                  size="small"
                                  data-action="dataset-variable-delete"
                                  onClick={() => edit((draft) => void draft.variables!.splice(index, 1))}
                                >
                                  {t("settings.dataset.delete")}
                                </ButtonV2>
                              </div>
                              <Show when={variable().about}>
                                {(about) => <p class="dataset-editor-hint" data-slot="dataset-variable-asks">{about()}</p>}
                              </Show>
                              <Text
                                slot="dataset-variable-value"
                                label={t("settings.dataset.variable.value")}
                                value={variable().value}
                                onInput={(value) => edit((draft) => void (draft.variables![index]!.value = value))}
                                hint={<code>{`#<${variable().name || "NAME"}>`}</code>}
                              />
                              <Text
                                slot="dataset-variable-about"
                                label={t("settings.dataset.variable.about")}
                                value={variable().about}
                                least={1}
                                onInput={(value) =>
                                  edit((draft) => {
                                    const item = draft.variables![index]!
                                    if (value.trim() === "") delete item.about
                                    else item.about = value
                                  })
                                }
                              />
                            </div>
                          )
                        }}
                      </Index>
                      <div>
                        <ButtonV2
                          variant="neutral"
                          size="small"
                          data-action="dataset-variable-add"
                          onClick={() =>
                            edit(
                              (draft) => void (draft.variables = [...(draft.variables ?? []), { name: "", value: "" }]),
                            )
                          }
                        >
                          {t("settings.dataset.variable.add")}
                        </ButtonV2>
                      </div>
                    </div>
                  </Match>

                  <Match when={section() === "viscerals"}>
                    <div class="dataset-editor-pane" data-slot="dataset-viscerals">
                      <p class="dataset-editor-hint">{t("settings.dataset.viscerals.about")}</p>
                      <Show
                        when={doc.viscerals}
                        fallback={
                          <div>
                            <ButtonV2
                              variant="neutral"
                              size="small"
                              data-action="dataset-viscerals-start"
                              onClick={startViscerals}
                            >
                              {t("settings.dataset.viscerals.start")}
                            </ButtonV2>
                          </div>
                        }
                      >
                        <div class="dataset-editor-card" data-slot="dataset-viscerals-builtin">
                          <span class="dataset-editor-label">{t("settings.dataset.viscerals.builtin")}</span>
                          <div class="dataset-editor-flags">
                            <For each={VISCERAL_FLAGS}>
                              {(flag) => (
                                <Toggle
                                  data-slot={`dataset-visceral-${flag}`}
                                  checked={doc.viscerals?.builtin?.[flag] === true}
                                  onChange={(on) =>
                                    editViscerals((viscerals) => {
                                      const builtin = (viscerals.builtin ??= {})
                                      if (on) builtin[flag] = true
                                      else delete builtin[flag]
                                    })
                                  }
                                >
                                  {t(`settings.dataset.visceral.flag.${flag}`)}
                                </Toggle>
                              )}
                            </For>
                          </div>
                          <label class="dataset-editor-field">
                            <span class="dataset-editor-label">{t("settings.dataset.viscerals.act")}</span>
                            <TextInputV2
                              data-slot="dataset-visceral-act"
                              value={(doc.viscerals?.builtin?.act ?? []).join(", ")}
                              placeholder="cover, steer, brake"
                              onChange={(event) => {
                                const verbs = event.currentTarget.value.split(/[\s,]+/).filter((verb) => verb !== "")
                                editViscerals((viscerals) => {
                                  const builtin = (viscerals.builtin ??= {})
                                  if (verbs.length > 0) builtin.act = verbs
                                  else delete builtin.act
                                })
                              }}
                            />
                          </label>
                        </div>

                        <span class="dataset-editor-label">{t("settings.dataset.viscerals.custom")}</span>
                        <VisceralCards
                          kind="custom"
                          list={doc.viscerals?.custom ?? []}
                          placeholder="press_button"
                          change={(change) => editViscerals((viscerals) => change((viscerals.custom ??= [])))}
                        />

                        <span class="dataset-editor-label">{t("settings.dataset.viscerals.tools")}</span>
                        <VisceralCards
                          kind="tool"
                          list={doc.viscerals?.tools ?? []}
                          placeholder="shell"
                          change={(change) => editViscerals((viscerals) => change((viscerals.tools ??= [])))}
                        />

                        <div>
                          <ButtonV2
                            variant="ghost-muted"
                            size="small"
                            data-action="dataset-viscerals-stop"
                            onClick={() => void stopViscerals()}
                          >
                            {t("settings.dataset.viscerals.stop")}
                          </ButtonV2>
                        </div>
                      </Show>
                    </div>
                  </Match>

                  <Match when={section() === "tools"}>
                    <div class="dataset-editor-pane" data-slot="dataset-tools">
                      <p class="dataset-editor-hint">{t("settings.dataset.tools.about")}</p>
                      <ToolCards list={tools()} change={(change) => edit((draft) => change((draft.tools ??= [])))} />
                    </div>
                  </Match>

                  <Match when={section() === "conversations" && picked() === undefined}>
                    <div class="dataset-editor-pane" data-slot="dataset-conversations">
                      <div class="dataset-editor-row">
                        <TextInputV2
                          data-slot="dataset-filter"
                          value={filter()}
                          placeholder={t("settings.dataset.filter")}
                          onInput={(event) => setFilter(event.currentTarget.value)}
                        />
                        <ButtonV2
                          variant="neutral"
                          size="small"
                          data-action="dataset-conversation-add"
                          onClick={addConversation}
                        >
                          {t("settings.dataset.conversation.add")}
                        </ButtonV2>
                      </div>
                      <ol class="dataset-editor-list">
                        <For each={shown()}>
                          {(item) => (
                            <li>
                              <button
                                type="button"
                                class="dataset-editor-item"
                                data-action="dataset-conversation-open"
                                onClick={() => setPicked(item.index)}
                              >
                                <span class="dataset-editor-number">{item.index + 1}</span>
                                <span class="dataset-editor-item-text">
                                  {firstUserLine(item.conversation) ?? t("settings.dataset.conversation.empty")}
                                </span>
                                <span class="dataset-editor-hint">
                                  {t("settings.dataset.conversation.count", {
                                    count: item.conversation.messages.length,
                                  })}
                                  {typeof item.conversation.note === "string" && item.conversation.note !== ""
                                    ? ` · ${item.conversation.note}`
                                    : ""}
                                </span>
                              </button>
                            </li>
                          )}
                        </For>
                      </ol>
                    </div>
                  </Match>

                  <Match when={section() === "conversations" && picked() !== undefined}>
                    {(() => {
                      const index = () => picked()!
                      const conversation = () => conversations()[index()]
                      return (
                        <Show when={conversation()}>
                          {(current) => (
                            <div class="dataset-editor-pane" data-slot="dataset-conversation">
                              <div class="dataset-editor-row">
                                <ButtonV2
                                  variant="ghost"
                                  size="small"
                                  data-action="dataset-conversation-back"
                                  onClick={() => setPicked(undefined)}
                                >
                                  {t("settings.dataset.conversation.back")}
                                </ButtonV2>
                                <span class="dataset-editor-number">
                                  {t("settings.dataset.conversation.number", {
                                    number: index() + 1,
                                    total: conversations().length,
                                  })}
                                </span>
                                <ButtonV2
                                  variant="ghost-muted"
                                  size="small"
                                  data-action="dataset-conversation-duplicate"
                                  onClick={() => duplicateConversation(index())}
                                >
                                  {t("settings.dataset.conversation.duplicate")}
                                </ButtonV2>
                                <ButtonV2
                                  variant="ghost-muted"
                                  size="small"
                                  data-action="dataset-conversation-delete"
                                  onClick={() => void removeConversation(index())}
                                >
                                  {t("settings.dataset.delete")}
                                </ButtonV2>
                              </div>
                              <label class="dataset-editor-field">
                                <span class="dataset-editor-label">{t("settings.dataset.conversation.note")}</span>
                                <TextInputV2
                                  data-slot="dataset-conversation-note"
                                  value={typeof current().note === "string" ? current().note : ""}
                                  onInput={(event) =>
                                    edit(
                                      (draft) => void (draft.conversations![index()]!.note = event.currentTarget.value),
                                    )
                                  }
                                />
                              </label>
                              <Index each={current().messages}>
                                {(message, at) => (
                                  <div
                                    class="dataset-editor-message"
                                    data-slot="dataset-message"
                                    data-role={message().role}
                                  >
                                    <div class="dataset-editor-row">
                                      <SelectV2<DatasetMessage["role"]>
                                        appearance="inline"
                                        aria-label={t("settings.dataset.message.role")}
                                        options={[...ROLES]}
                                        current={message().role}
                                        value={(role) => role}
                                        label={(role) => t(`settings.dataset.role.${role}`)}
                                        onSelect={(role) =>
                                          role !== null && editMessage(index(), at, (draft) => void (draft.role = role))
                                        }
                                      />
                                      <span class="dataset-editor-spacer" />
                                      <ButtonV2
                                        variant="ghost-muted"
                                        size="small"
                                        aria-label={t("settings.dataset.message.up")}
                                        disabled={at === 0}
                                        onClick={() => moveMessage(index(), at, -1)}
                                      >
                                        ↑
                                      </ButtonV2>
                                      <ButtonV2
                                        variant="ghost-muted"
                                        size="small"
                                        aria-label={t("settings.dataset.message.down")}
                                        disabled={at === current().messages.length - 1}
                                        onClick={() => moveMessage(index(), at, 1)}
                                      >
                                        ↓
                                      </ButtonV2>
                                      <ButtonV2
                                        variant="ghost-muted"
                                        size="small"
                                        data-action="dataset-message-delete"
                                        onClick={() => removeMessage(index(), at)}
                                      >
                                        {t("settings.dataset.delete")}
                                      </ButtonV2>
                                    </div>
                                    <Show when={message().role === "assistant"}>
                                      <Text
                                        slot="dataset-message-thinking"
                                        label={t("settings.dataset.message.thinking")}
                                        value={message().reasoning_content}
                                        onInput={(value) =>
                                          editMessage(index(), at, (draft) => {
                                            if (value === "") delete draft.reasoning_content
                                            else draft.reasoning_content = value
                                          })
                                        }
                                      />
                                    </Show>
                                    <Text
                                      slot="dataset-message-content"
                                      label={t(`settings.dataset.message.content.${message().role}`)}
                                      value={message().content}
                                      onInput={(value) =>
                                        editMessage(index(), at, (draft) => void (draft.content = value))
                                      }
                                    />
                                    <Show when={message().role === "assistant"}>
                                      <Index each={message().tool_calls ?? []}>
                                        {(call, callAt) => (
                                          <div class="dataset-editor-call" data-slot="dataset-tool-call">
                                            <div class="dataset-editor-row">
                                              <span class="dataset-editor-label">
                                                {t("settings.dataset.call.tool")}
                                              </span>
                                              <SelectV2<string>
                                                appearance="inline"
                                                aria-label={t("settings.dataset.call.tool")}
                                                options={[
                                                  ...new Set(
                                                    [...toolNames(), call().function.name].filter(
                                                      (name) => name !== "",
                                                    ),
                                                  ),
                                                ]}
                                                current={call().function.name}
                                                value={(name) => name}
                                                label={(name) =>
                                                  toolNames().includes(name)
                                                    ? name
                                                    : t("settings.dataset.call.undefined", { name })
                                                }
                                                onSelect={(name) =>
                                                  name !== null &&
                                                  editMessage(
                                                    index(),
                                                    at,
                                                    (draft) => void (draft.tool_calls![callAt]!.function.name = name),
                                                  )
                                                }
                                              />
                                              <span class="dataset-editor-spacer" />
                                              <ButtonV2
                                                variant="ghost-muted"
                                                size="small"
                                                data-action="dataset-call-delete"
                                                onClick={() =>
                                                  editMessage(index(), at, (draft) => {
                                                    draft.tool_calls!.splice(callAt, 1)
                                                    if (draft.tool_calls!.length === 0) delete draft.tool_calls
                                                  })
                                                }
                                              >
                                                {t("settings.dataset.delete")}
                                              </ButtonV2>
                                            </div>
                                            <JsonText
                                              slot="dataset-call-arguments"
                                              label={t("settings.dataset.call.arguments")}
                                              value={argumentsObject(call().function.arguments)}
                                              onValid={(value) =>
                                                editMessage(
                                                  index(),
                                                  at,
                                                  (draft) =>
                                                    void (draft.tool_calls![callAt]!.function.arguments = value),
                                                )
                                              }
                                            />
                                          </div>
                                        )}
                                      </Index>
                                      <div>
                                        <ButtonV2
                                          variant="ghost"
                                          size="small"
                                          data-action="dataset-call-add"
                                          disabled={toolNames().length === 0}
                                          title={
                                            toolNames().length === 0 ? t("settings.dataset.call.noTools") : undefined
                                          }
                                          onClick={() =>
                                            editMessage(index(), at, (draft) => {
                                              draft.tool_calls = [
                                                ...(draft.tool_calls ?? []),
                                                {
                                                  type: "function",
                                                  function: { name: toolNames()[0]!, arguments: {} },
                                                },
                                              ]
                                            })
                                          }
                                        >
                                          {t("settings.dataset.call.add")}
                                        </ButtonV2>
                                      </div>
                                    </Show>
                                    <div class="dataset-editor-insert">
                                      <span class="dataset-editor-hint">{t("settings.dataset.message.insert")}</span>
                                      <For each={ROLES}>
                                        {(role) => (
                                          <ButtonV2
                                            variant="ghost"
                                            size="small"
                                            data-action={`dataset-insert-${role}`}
                                            onClick={() => insertMessage(index(), at, role)}
                                          >
                                            {t(`settings.dataset.role.${role}`)}
                                          </ButtonV2>
                                        )}
                                      </For>
                                    </div>
                                  </div>
                                )}
                              </Index>
                              <Show when={current().messages.length === 0}>
                                <div class="dataset-editor-insert">
                                  <For each={ROLES}>
                                    {(role) => (
                                      <ButtonV2
                                        variant="ghost"
                                        size="small"
                                        onClick={() => insertMessage(index(), -1, role)}
                                      >
                                        {t(`settings.dataset.role.${role}`)}
                                      </ButtonV2>
                                    )}
                                  </For>
                                </div>
                              </Show>
                            </div>
                          )}
                        </Show>
                      )
                    })()}
                  </Match>
                </Switch>
              </>
            )}
          </Show>
        </Show>
      </DialogBody>
    </Dialog>
  )
}
