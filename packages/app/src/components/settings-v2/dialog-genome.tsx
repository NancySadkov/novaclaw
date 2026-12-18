import {
  type Component,
  For,
  Index,
  type JSX,
  Match,
  Show,
  Switch,
  createMemo,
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
import { genomeChanges, nothingChanged, type GenomeParts } from "./genome-changes"
import { withNameVariables } from "./genome-names"
import { numberEntry, weightEntry, weightPlan, weightTotal, WEIGHT_LEAST, WEIGHT_MOST, type NumberEntry } from "./genome-weight"
import {
  blankSegment,
  firstMateLine,
  INSERTED_TAGS,
  isBare,
  rowsOf,
  rowText,
  setLiteral,
  setSystem,
  setValue,
  systemModeOf,
  turnCount,
  valueOf,
  type GenomeSegment,
  type RowTag,
  type SystemMode,
} from "./genome-segment"

export const SECTION_KINDS = ["identity", "skill", "opinions", "memories", "other"] as const
export type SectionKind = (typeof SECTION_KINDS)[number]
export const SPLICE_ROLES = ["host", "guest", "none"] as const
export type SpliceRole = (typeof SPLICE_ROLES)[number]

export interface GenomeSection {
  id: string
  title?: string
  about?: string
  kind?: SectionKind
  on?: boolean
  weight?: number
  germline?: boolean
  splice?: SpliceRole
  segments: GenomeSegment[]
  [key: string]: unknown
}

export interface GenomeTrain {
  epochs: number
  no_think: number
  erase_identity: boolean
  test_after: boolean
  unlearn: string[]
}

export interface GenomeTool {
  type: "function"
  function: { name: string; description?: string; parameters?: unknown }
}

export interface GenomeVariable {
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

export interface GenomeVisceralLine {
  name: string
  params?: string[]
  example?: string[]
  about: string
}

export interface GenomeViscerals {
  builtin?: Partial<Record<VisceralFlag, boolean>> & { act?: string[] }
  custom?: GenomeVisceralLine[]
  tools?: GenomeVisceralLine[]
}

export interface GenomeDocument {
  format: string
  name?: string
  description?: string
  lineage?: { generation?: number; parents?: { name: string; generation: number; fingerprint: string }[] }
  link?: { seed?: number; splice?: number }
  train?: GenomeTrain
  system_prompt?: string
  variables?: GenomeVariable[]
  tools?: GenomeTool[]
  viscerals?: GenomeViscerals
  sections?: GenomeSection[]
  [key: string]: unknown
}

export interface GenomeOpened {
  readonly document: GenomeDocument
  readonly file?: string
  readonly convertedFrom?: string
}

export interface GenomeSaved {
  readonly ok: boolean
  readonly file?: string
  readonly examples?: number
  readonly problem?: string
  readonly error?: string
}

export interface EpochPreview {
  readonly ok: boolean
  readonly examples?: number
  readonly spliced?: number
  readonly duplicates?: number
  readonly withoutThinking?: number
  readonly byModel?: number
  readonly germline?: number
  readonly sections?: readonly { id: string; title: string; on: boolean; conversations: number; linked: number }[]
  readonly warnings?: readonly { level: "info" | "weak" | "strong"; text: string }[]
  readonly jsonl?: string
  readonly error?: string
}

export interface Recombined {
  readonly ok: boolean
  readonly file?: string
  readonly name?: string
  readonly generation?: number
  readonly conversations?: number
  readonly error?: string
}

export interface GenomeClient {
  readonly open: () => Promise<GenomeOpened>
  readonly save: (document: GenomeDocument) => Promise<GenomeSaved>
  readonly saveParts: (parts: GenomeParts) => Promise<GenomeSaved>
  readonly downloadZip: () => Promise<void>
  readonly read: (file: string) => Promise<GenomeOpened>
  readonly pickGenome: () => Promise<string | undefined>
  readonly epoch: (input: { document: GenomeDocument; date?: string; noThink?: number }) => Promise<EpochPreview>
  readonly recombine: (input: { partner: string; name: string; seed?: number }) => Promise<Recombined>
  readonly download: (name: string, text: string) => void
}

type Tab = "about" | "train" | "variables" | "viscerals" | "tools" | "sections" | "epoch" | "family"
type SaveState =
  | { readonly kind: "saved" | "saving" | "unsaved" }
  | { readonly kind: "failed"; readonly detail: string }

const VARIABLE_NAME = /^[A-Z][A-Z0-9_]*$/
const VISCERAL_NAME = /^[a-z_]+$/
const SECTION_ID = /^[a-z][a-z0-9-]{0,39}$/
const AUTOSAVE_MS = 1_500
const SEED_LEAST = -2_147_483_648
const SEED_MOST = 2_147_483_647
const SYSTEM_MODES: readonly SystemMode[] = ["shared", "own", "none"]
const CHECK_TONE: Record<"info" | "weak" | "strong", string> = {
  info: "genome-editor-hint",
  weak: "genome-editor-warning",
  strong: "genome-editor-problem",
}

const spliceRoleOf = (kind: SectionKind): SpliceRole => (kind === "skill" ? "host" : kind === "other" ? "none" : "guest")

const slugOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^[^a-z]+/, "")
    .slice(0, 40) || "section"

const freeId = (taken: readonly string[], wanted: string) => {
  const base = SECTION_ID.test(wanted) ? wanted : slugOf(wanted)
  if (!taken.includes(base)) return base
  for (let index = 2; ; index++) {
    const next = `${base.slice(0, 36)}-${index}`
    if (!taken.includes(next)) return next
  }
}

const rowsFor = (text: string | null | undefined, least = 2, most = 24) =>
  Math.min(most, Math.max(least, (text ?? "").split("\n").length + 1))

const jsonText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value ?? {}, null, 2))



const Text: Component<{
  label: string
  value: string | null | undefined
  onInput: (value: string) => void
  slot: string
  placeholder?: string
  least?: number
  hint?: JSX.Element
}> = (props) => (
  <label class="genome-editor-field" data-slot={props.slot}>
    <span class="genome-editor-label">{props.label}</span>
    <TextareaV2
      value={props.value ?? ""}
      rows={rowsFor(props.value, props.least)}
      placeholder={props.placeholder}
      spellcheck={false}
      onInput={(event) => props.onInput(event.currentTarget.value)}
    />
    <Show when={props.hint}>
      <span class="genome-editor-hint">{props.hint}</span>
    </Show>
  </label>
)

const Line: Component<{
  label: string
  value: string
  onChange: (value: string, input: HTMLInputElement) => void
  slot: string
  placeholder?: string
  invalid?: boolean
  hint?: JSX.Element
}> = (props) => (
  <label class="genome-editor-field" data-slot={props.slot}>
    <span class="genome-editor-label">{props.label}</span>
    <TextInputV2
      value={props.value}
      placeholder={props.placeholder}
      invalid={props.invalid}
      onChange={(event) => props.onChange(event.currentTarget.value, event.currentTarget)}
    />
    <Show when={props.hint}>
      <span class="genome-editor-hint">{props.hint}</span>
    </Show>
  </label>
)

const EntryNote: Component<{ entry: NumberEntry | undefined; least: number; most: number }> = (props) => {
  const language = useLanguage()
  return (
    <Show when={props.entry?.ok === false ? props.entry : undefined}>
      {(entry) => (
        <span class="genome-editor-hint" data-invalid="">
          {entry().reason === "notNumber"
            ? language.t("settings.genome.number.notNumber", { typed: entry().typed, kept: entry().value })
            : language.t("settings.genome.number.outside", { typed: entry().typed, least: props.least, most: props.most, kept: entry().value })}
        </span>
      )}
    </Show>
  )
}

const JsonText: Component<{ label: string; value: unknown; onValid: (value: unknown) => void; slot: string }> = (
  props,
) => {
  const language = useLanguage()
  const [text, setText] = createSignal(jsonText(props.value))
  const [invalid, setInvalid] = createSignal(false)
  return (
    <label class="genome-editor-field" data-slot={props.slot}>
      <span class="genome-editor-label">{props.label}</span>
      <TextareaV2
        class="genome-editor-code"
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
        <span class="genome-editor-hint" data-invalid="">
          {language.t("settings.genome.json.invalid")}
        </span>
      </Show>
    </label>
  )
}

const blankTool = (): GenomeTool => ({
  type: "function",
  function: { name: "", description: "", parameters: { type: "object", properties: {} } },
})

const ToolCards: Component<{
  list: readonly GenomeTool[]
  change: (change: (tools: GenomeTool[]) => void) => void
}> = (props) => {
  const language = useLanguage()
  const t = language.t
  const confirm = useConfirm()
  return (
    <>
      <Index each={props.list}>
        {(tool, index) => (
          <div class="genome-editor-card" data-slot="genome-tool">
            <div class="genome-editor-row">
              <TextInputV2
                aria-label={t("settings.genome.tool.name")}
                value={tool().function.name}
                placeholder="websearch"
                onInput={(event) =>
                  props.change((tools) => void (tools[index]!.function.name = event.currentTarget.value.trim()))
                }
              />
              <ButtonV2
                variant="ghost-muted"
                size="small"
                data-action="genome-tool-delete"
                onClick={async () => {
                  const yes = await confirm({
                    title: t("settings.genome.tool.delete.title", { name: tool().function.name || "?" }),
                    description: t("settings.genome.tool.delete.detail"),
                    confirmLabel: t("settings.genome.delete"),
                  })
                  if (yes) props.change((tools) => void tools.splice(index, 1))
                }}
              >
                {t("settings.genome.delete")}
              </ButtonV2>
            </div>
            <Text
              slot="genome-tool-description"
              label={t("settings.genome.tool.description")}
              value={tool().function.description}
              onInput={(value) => props.change((tools) => void (tools[index]!.function.description = value))}
            />
            <JsonText
              slot="genome-tool-parameters"
              label={t("settings.genome.tool.parameters")}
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
          data-action="genome-tool-add"
          onClick={() => props.change((tools) => void tools.push(blankTool()))}
        >
          {t("settings.genome.tool.add")}
        </ButtonV2>
      </div>
    </>
  )
}

const VisceralCards: Component<{
  kind: "custom" | "tool"
  list: readonly GenomeVisceralLine[]
  change: (change: (list: GenomeVisceralLine[]) => void) => void
  placeholder: string
}> = (props) => {
  const language = useLanguage()
  const t = language.t
  return (
    <>
      <Index each={props.list}>
        {(line, index) => (
          <div class="genome-editor-card" data-slot={`genome-visceral-${props.kind}`}>
            <div class="genome-editor-row">
              <TextInputV2
                aria-label={t("settings.genome.visceral.name")}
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
                aria-label={t("settings.genome.visceral.params")}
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
                data-action="genome-visceral-delete"
                onClick={() => props.change((list) => void list.splice(index, 1))}
              >
                {t("settings.genome.delete")}
              </ButtonV2>
            </div>
            <Text
              slot="genome-visceral-about"
              label={t("settings.genome.visceral.about")}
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
          data-action={`genome-visceral-${props.kind}-add`}
          onClick={() => props.change((list) => void list.push({ name: "", about: "" }))}
        >
          {t(props.kind === "tool" ? "settings.genome.visceral.tool.add" : "settings.genome.visceral.add")}
        </ButtonV2>
      </div>
    </>
  )
}

const kindOf = (section: GenomeSection): SectionKind => section.kind ?? "other"

export const DialogGenome: Component<{
  agentName: string
  client: GenomeClient
  onSaved?: (saved: GenomeSaved) => void
}> = (props) => {
  const language = useLanguage()
  const t = language.t
  const confirm = useConfirm()
  const [doc, setDoc] = createStore<GenomeDocument>({ format: "" })
  const [inFolder, setInFolder] = createSignal(false)
  let baseline: GenomeDocument | undefined
  const [opened, setOpened] = createSignal<GenomeOpened>()
  const [openError, setOpenError] = createSignal<string>()
  void props.client.open().then(
    (result) => {
      setDoc(structuredClone(result.document))
      baseline = structuredClone(result.document)
      setInFolder(result.file !== undefined && result.convertedFrom === undefined)
      setOpened(result)
    },
    (error: unknown) => setOpenError(error instanceof Error ? error.message : String(error)),
  )
  const [tab, setTab] = createSignal<Tab>("sections")
  const [pickedSection, setPickedSection] = createSignal<number>()
  const [picked, setPicked] = createSignal<number>()
  const [filter, setFilter] = createSignal("")
  const [state, setState] = createSignal<SaveState>({ kind: "saved" })
  const [file, setFile] = createSignal<string>()
  const [problem, setProblem] = createSignal<string>()
  const [donor, setDonor] = createSignal<{ file: string; sections: GenomeSection[] }>()
  const [donorError, setDonorError] = createSignal<string>()
  const [previewDate, setPreviewDate] = createSignal("")
  const [previewNoThink, setPreviewNoThink] = createSignal("")
  const [preview, setPreview] = createSignal<EpochPreview>()
  const [previewing, setPreviewing] = createSignal(false)
  const [partner, setPartner] = createSignal("")
  const [childName, setChildName] = createSignal("")
  const [childSeed, setChildSeed] = createSignal("")
  const [child, setChild] = createSignal<Recombined>()
  const [breeding, setBreeding] = createSignal(false)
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
        const parts = inFolder() && baseline !== undefined ? genomeChanges(baseline, snapshot) : undefined
        if (parts !== undefined && nothingChanged(parts)) {
          if (!dirty) setState({ kind: "saved" })
          return
        }
        const saved = parts === undefined ? await props.client.save(snapshot) : await props.client.saveParts(parts)
        if (!saved.ok) {
          dirty = true
          setState({ kind: "failed", detail: saved.error ?? "" })
          return
        }
        baseline = snapshot
        setInFolder(true)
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

  const edit = (change: (draft: GenomeDocument) => void) => {
    setDoc(produce(change))
    dirty = true
    setState({ kind: "unsaved" })
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => void save(), AUTOSAVE_MS)
  }

  onCleanup(() => void save())

  const sections = () => doc.sections ?? []
  const tools = () => doc.tools ?? []
  const variables = () => doc.variables ?? []
  const totalConversations = () => sections().reduce((sum, section) => sum + section.segments.length, 0)
  const toolNames = createMemo(() =>
    tools()
      .map((tool) => tool.function.name)
      .filter((name) => name.trim() !== ""),
  )
  const variableValue = (name: string) => variables().find((variable) => variable.name === name)?.value
  const names = () => ({ agent: variableValue("YOU"), user: variableValue("MATE") })

  const section = () => {
    const at = pickedSection()
    return at === undefined ? undefined : sections()[at]
  }
  const conversations = () => section()?.segments ?? []
  const shown = createMemo(() => {
    const needle = filter().trim().toLowerCase()
    return conversations()
      .map((segment, index) => ({ segment, index }))
      .filter(({ segment }) => needle === "" || segment.some((element) => element.toLowerCase().includes(needle)))
  })

  const editSection = (at: number, change: (draft: GenomeSection) => void) =>
    edit((draft) => change(draft.sections![at]!))

  const addSection = () => {
    edit((draft) => {
      const taken = (draft.sections ?? []).map((item) => item.id)
      const id = freeId(taken, "section")
      draft.sections = [
        ...(draft.sections ?? []),
        { id, title: t("settings.genome.section.untitled"), kind: "other", on: true, weight: 1, germline: false, splice: "none", segments: [] },
      ]
    })
  }

  const removeSection = async (at: number) => {
    const target = sections()[at]
    if (target === undefined) return
    const yes = await confirm({
      title: t("settings.genome.section.delete.title", {
        title: target.title ?? target.id,
        count: target.segments.length,
      }),
      description: t("settings.genome.section.delete.detail"),
      confirmLabel: t("settings.genome.delete"),
    })
    if (!yes) return
    edit((draft) => void draft.sections!.splice(at, 1))
    setPickedSection(undefined)
  }

  const pickDonor = async () => {
    setDonorError(undefined)
    const chosen = await props.client.pickGenome()
    if (chosen === undefined) return
    try {
      const read = await props.client.read(chosen)
      setDonor({ file: chosen, sections: read.document.sections ?? [] })
    } catch (error) {
      setDonor(undefined)
      setDonorError(error instanceof Error ? error.message : String(error))
    }
  }

  const copyIn = (copied: GenomeSection) =>
    edit((draft) => {
      const taken = (draft.sections ?? []).map((item) => item.id)
      draft.sections = [...(draft.sections ?? []), { ...structuredClone(copied), id: freeId(taken, copied.id) }]
    })

  const addConversation = () => {
    const at = pickedSection()
    if (at === undefined) return
    editSection(at, (draft) => void draft.segments.push(blankSegment()))
    setPicked(conversations().length - 1)
  }

  const removeConversation = async (index: number) => {
    const at = pickedSection()
    if (at === undefined) return
    const yes = await confirm({
      title: t("settings.genome.conversation.delete.title", { number: index + 1 }),
      description: firstMateLine(conversations()[index]!) ?? "",
      confirmLabel: t("settings.genome.delete"),
    })
    if (!yes) return
    editSection(at, (draft) => void draft.segments.splice(index, 1))
    setPicked(undefined)
  }

  const duplicateConversation = (index: number) => {
    const at = pickedSection()
    if (at === undefined) return
    editSection(at, (draft) => void draft.segments.splice(index + 1, 0, structuredClone(unwrap(draft.segments[index]!))))
    setPicked(index + 1)
  }

  const editConversation = (index: number, change: (draft: GenomeSegment) => void) => {
    const at = pickedSection()
    if (at === undefined) return
    editSection(at, (draft) => change(draft.segments[index]!))
  }

  const editRow = (conversation: number, element: number, tag: RowTag, text: string) =>
    editConversation(conversation, (draft) => void (draft[element] = rowText(tag, text)))

  const insertRow = (conversation: number, after: number, tag: RowTag) =>
    editConversation(conversation, (draft) => void draft.splice(after + 1, 0, rowText(tag, tag === "call" ? (toolNames()[0] ?? "") : "")))

  const moveRow = (conversation: number, element: number, by: -1 | 1) =>
    editConversation(conversation, (draft) => {
      const rows = rowsOf(draft).map((row) => row.at)
      const target = rows[rows.indexOf(element) + by]
      if (target === undefined) return
      const moved = draft[element]!
      draft[element] = draft[target]!
      draft[target] = moved
    })

  const removeRow = (conversation: number, element: number) => editConversation(conversation, (draft) => void draft.splice(element, 1))

  const editTrain = (change: (train: GenomeTrain) => void) =>
    edit((draft) => {
      if (draft.train !== undefined) change(draft.train)
    })

  const editViscerals = (change: (viscerals: GenomeViscerals) => void) =>
    edit((draft) => change((draft.viscerals ??= {})))

  const startViscerals = () => editViscerals((viscerals) => void (viscerals.builtin ??= { calc: true }))

  const stopViscerals = async () => {
    const yes = await confirm({
      title: t("settings.genome.viscerals.stop.title"),
      description: t("settings.genome.viscerals.stop.detail"),
      confirmLabel: t("settings.genome.viscerals.stop"),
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
    const written = names()
    const snapshot = structuredClone(unwrap(doc))
    const parts = {
      system_prompt: snapshot.system_prompt,
      tools: snapshot.tools,
      viscerals: snapshot.viscerals,
      sections: snapshot.sections,
    }
    const result = withNameVariables(parts, written)
    if (result.count === 0) {
      setState({ kind: "failed", detail: t("settings.genome.names.none") })
      return
    }
    const yes = await confirm({
      title: t("settings.genome.names.title", { count: result.count }),
      description: t("settings.genome.names.detail", {
        agent: written.agent?.trim() || "—",
        user: written.user?.trim() || "—",
      }),
      confirmLabel: t("settings.genome.names.confirm"),
    })
    if (!yes) return
    edit((draft) => {
      if (result.value.system_prompt !== undefined) draft.system_prompt = result.value.system_prompt
      if (result.value.tools !== undefined) draft.tools = result.value.tools
      if (result.value.viscerals !== undefined) draft.viscerals = result.value.viscerals
      if (result.value.sections !== undefined) draft.sections = result.value.sections
    })
  }

  const entryProblem = (entry: Extract<NumberEntry, { ok: false }>, least: number, most: number) =>
    entry.reason === "notNumber"
      ? t("settings.genome.number.notNumberAction", { typed: entry.typed })
      : t("settings.genome.number.outsideAction", { typed: entry.typed, least, most })

  const runPreview = async () => {
    setPreviewing(true)
    try {
      const noThink = previewNoThink().trim()
      const share = noThink === "" ? undefined : numberEntry(noThink, 0, 0, 100, 0)
      if (share !== undefined && !share.ok) {
        setPreview({ ok: false, error: entryProblem(share, 0, 100) })
        return
      }
      setPreview(
        await props.client.epoch({
          document: structuredClone(unwrap(doc)),
          ...(previewDate().trim() === "" ? {} : { date: previewDate().trim() }),
          ...(share === undefined ? {} : { noThink: share.value }),
        }),
      )
    } catch (error) {
      setPreview({ ok: false, error: error instanceof Error ? error.message : String(error) })
    } finally {
      setPreviewing(false)
    }
  }

  const pickPartner = async () => {
    const chosen = await props.client.pickGenome()
    if (chosen !== undefined) setPartner(chosen)
  }

  const makeChild = async () => {
    setBreeding(true)
    try {
      await save()
      const typed = childSeed().trim()
      const seed = typed === "" ? undefined : numberEntry(typed, 0, SEED_LEAST, SEED_MOST, 0)
      if (seed !== undefined && !seed.ok) {
        setChild({ ok: false, error: entryProblem(seed, SEED_LEAST, SEED_MOST) })
        return
      }
      setChild(
        await props.client.recombine({
          partner: partner(),
          name: childName().trim(),
          ...(seed === undefined ? {} : { seed: seed.value }),
        }),
      )
    } catch (error) {
      setChild({ ok: false, error: error instanceof Error ? error.message : String(error) })
    } finally {
      setBreeding(false)
    }
  }

  const statusText = () => {
    const current = state()
    if (current.kind === "failed") return t("settings.genome.state.failed", { detail: current.detail })
    return t(`settings.genome.state.${current.kind}`)
  }

  const NAV: readonly { readonly id: Tab; readonly label: () => string; readonly shown?: () => boolean }[] = [
    { id: "about", label: () => t("settings.genome.tab.about") },
    { id: "train", label: () => t("settings.genome.tab.train") },
    { id: "variables", label: () => t("settings.genome.tab.variables", { count: variables().length }) },
    { id: "viscerals", label: () => t("settings.genome.tab.viscerals", { count: visceralCount() }) },
    {
      id: "tools",
      label: () => t("settings.genome.tab.tools", { count: tools().length }),
      shown: () => doc.viscerals === undefined || tools().length > 0,
    },
    {
      id: "sections",
      label: () => t("settings.genome.tab.sections", { count: sections().length, conversations: totalConversations() }),
    },
    { id: "epoch", label: () => t("settings.genome.tab.epoch") },
    { id: "family", label: () => t("settings.genome.tab.family") },
  ]

  const WeightHint: Component<{ item: GenomeSection; note: NumberEntry | undefined }> = (props) => {
    const trained = () => sections().filter((section) => section.on !== false && section.segments.length > 0)
    const plan = () => weightPlan(props.item.segments.length, props.item.weight ?? 1)
    const share = () => {
      const all = trained().reduce((sum, section) => sum + weightTotal(section.segments.length, section.weight ?? 1), 0)
      const own = weightTotal(props.item.segments.length, props.item.weight ?? 1)
      return all === 0 ? 0 : Math.round((own / all) * 100)
    }
    const counts = () => {
      const now = plan()
      if (now.kind === "empty") return t("settings.genome.section.weight.empty")
      if (now.kind === "single") return language.plural("settings.genome.section.weight.single", now.total)
      if (now.kind === "whole")
        return now.times === 1
          ? t("settings.genome.section.weight.once", { count: now.count })
          : t("settings.genome.section.weight.whole", { count: now.count, times: now.times, total: now.total })
      if (now.kind === "part") return t("settings.genome.section.weight.part", { count: now.count, picked: now.picked, left: now.left })
      return t("settings.genome.section.weight.mixed", { count: now.count, times: now.times, picked: now.picked, total: now.total })
    }
    return (
      <div class="genome-editor-field" data-slot="genome-section-weight-hint">
        <EntryNote entry={props.note} least={WEIGHT_LEAST} most={WEIGHT_MOST} />
        <span class="genome-editor-hint">
          <Show when={props.item.on !== false} fallback={t("settings.genome.section.weight.off")}>
            {counts()}
            <Show when={trained().length > 1 && plan().kind !== "empty"}>
              {" "}
              {t("settings.genome.section.weight.share", { share: share() })}
            </Show>
          </Show>
        </span>
      </div>
    )
  }

  const [seedNote, setSeedNote] = createSignal<NumberEntry>()
  const [epochsNote, setEpochsNote] = createSignal<NumberEntry>()
  const [noThinkNote, setNoThinkNote] = createSignal<NumberEntry>()
  const trainNumber = (
    key: "epochs" | "no_think",
    least: number,
    most: number,
    note: (entry: NumberEntry | undefined) => void,
  ) => (value: string, input: HTMLInputElement) => {
    const current = doc.train?.[key] ?? least
    if (value.trim() === "") {
      note(undefined)
      input.value = String(current)
      return
    }
    const entry = numberEntry(value, current, least, most, 0)
    note(entry.ok ? undefined : entry)
    input.value = String(entry.value)
    editTrain((train) => void (train[key] = entry.value))
  }
  const [spliceNote, setSpliceNote] = createSignal<NumberEntry>()

  const SectionCard: Component<{ at: number; item: GenomeSection }> = (card) => {
    const idBad = () => !SECTION_ID.test(card.item.id)
    const weight = () => card.item.weight ?? 1
    const [weightNote, setWeightNote] = createSignal<NumberEntry>()
    return (
      <div class="genome-editor-card" data-slot="genome-section" data-kind={kindOf(card.item)} data-on={card.item.on !== false}>
        <div class="genome-editor-row">
          <Toggle
            data-slot="genome-section-on"
            checked={card.item.on !== false}
            onChange={(on) => editSection(card.at, (draft) => void (draft.on = on))}
          >
            {t("settings.genome.section.on")}
          </Toggle>
          <TextInputV2
            aria-label={t("settings.genome.section.title")}
            value={card.item.title ?? ""}
            placeholder={card.item.id}
            onInput={(event) => editSection(card.at, (draft) => void (draft.title = event.currentTarget.value))}
          />
          <span class="genome-editor-spacer" />
          <ButtonV2
            variant="neutral"
            size="small"
            data-action="genome-section-open"
            onClick={() => {
              setPickedSection(card.at)
              setPicked(undefined)
              setFilter("")
            }}
          >
            {t("settings.genome.section.open", { count: card.item.segments.length })}
          </ButtonV2>
        </div>
        <div class="genome-editor-row genome-editor-controls">
          <label class="genome-editor-field genome-editor-narrow">
            <span class="genome-editor-label">{t("settings.genome.section.id")}</span>
            <TextInputV2
              data-slot="genome-section-id"
              value={card.item.id}
              invalid={idBad()}
              onChange={(event) => {
                const wanted = event.currentTarget.value.trim().toLowerCase()
                const taken = sections()
                  .filter((_, index) => index !== card.at)
                  .map((other) => other.id)
                editSection(card.at, (draft) => void (draft.id = freeId(taken, wanted)))
              }}
            />
          </label>
          <label class="genome-editor-field genome-editor-narrow">
            <span class="genome-editor-label">{t("settings.genome.section.kind")}</span>
            <SelectV2<SectionKind>
              appearance="inline"
              aria-label={t("settings.genome.section.kind")}
              options={[...SECTION_KINDS]}
              current={kindOf(card.item)}
              value={(kind) => kind}
              label={(kind) => t(`settings.genome.section.kind.${kind}`)}
              onSelect={(kind) =>
                kind !== null &&
                editSection(card.at, (draft) => {
                  const before = spliceRoleOf(draft.kind ?? "other")
                  draft.kind = kind
                  if ((draft.splice ?? before) === before) draft.splice = spliceRoleOf(kind)
                })
              }
            />
          </label>
          <label class="genome-editor-field genome-editor-narrow">
            <span class="genome-editor-label">{t("settings.genome.section.weight")}</span>
            <TextInputV2
              data-slot="genome-section-weight"
              inputMode="decimal"
              value={String(weight())}
              invalid={weightNote()?.ok === false}
              onChange={(event) => {
                const entry = weightEntry(event.currentTarget.value, weight())
                setWeightNote(entry.ok ? undefined : entry)
                event.currentTarget.value = String(entry.value)
                editSection(card.at, (draft) => void (draft.weight = entry.value))
              }}
            />
          </label>
          <label class="genome-editor-field genome-editor-narrow">
            <span class="genome-editor-label">{t("settings.genome.section.splice")}</span>
            <SelectV2<SpliceRole>
              appearance="inline"
              aria-label={t("settings.genome.section.splice")}
              options={[...SPLICE_ROLES]}
              current={card.item.splice ?? spliceRoleOf(kindOf(card.item))}
              value={(role) => role}
              label={(role) => t(`settings.genome.section.splice.${role}`)}
              onSelect={(role) => role !== null && editSection(card.at, (draft) => void (draft.splice = role))}
            />
          </label>
          <Toggle
            data-slot="genome-section-germline"
            checked={card.item.germline === true}
            onChange={(on) => editSection(card.at, (draft) => void (draft.germline = on))}
          >
            {t("settings.genome.section.germline")}
          </Toggle>
        </div>
        <WeightHint item={card.item} note={weightNote()} />
        <Text
          slot="genome-section-about"
          label={t("settings.genome.section.about")}
          value={card.item.about}
          least={1}
          onInput={(value) =>
            editSection(card.at, (draft) => {
              if (value.trim() === "") delete draft.about
              else draft.about = value
            })
          }
        />
        <div class="genome-editor-row">
          <span class="genome-editor-spacer" />
          <ButtonV2
            variant="ghost-muted"
            size="small"
            data-action="genome-section-delete"
            onClick={() => void removeSection(card.at)}
          >
            {t("settings.genome.delete")}
          </ButtonV2>
        </div>
      </div>
    )
  }

  return (
    <Dialog size="full">
      <DialogHeader>
        <DialogTitle>{t("settings.genome.title", { name: props.agentName })}</DialogTitle>
      </DialogHeader>
      <DialogBody class="genome-editor" data-component="genome-editor">
        <Show
          when={openError() === undefined}
          fallback={<p data-slot="genome-editor-error">{openError()}</p>}
        >
          <Show when={opened()} fallback={<p class="genome-editor-hint">{t("settings.genome.loading")}</p>}>
            {(current) => (
              <>
                <div class="genome-editor-head">
                  <div class="genome-editor-status" data-slot="genome-editor-status" data-state={state().kind}>
                    <span>{statusText()}</span>
                    <span class="genome-editor-file">{file() ?? current().file ?? t("settings.genome.file.new")}</span>
                    <Show when={current().convertedFrom}>
                      {(from) => <span class="genome-editor-hint">{t("settings.genome.converted", { file: from() })}</span>}
                    </Show>
                    <Show when={problem()}>
                      {(detail) => (
                        <span class="genome-editor-problem" data-slot="genome-editor-problem">
                          {t("settings.genome.problem", { detail: detail() })}
                        </span>
                      )}
                    </Show>
                    <Show when={inFolder()}>
                      <ButtonV2
                        variant="ghost-muted"
                        size="small"
                        data-action="genome-zip"
                        title={t("settings.genome.zip.hint")}
                        onClick={() =>
                          void save()
                            .then(() => props.client.downloadZip())
                            .catch((error: unknown) => setState({ kind: "failed", detail: error instanceof Error ? error.message : String(error) }))
                        }
                      >
                        {t("settings.genome.zip")}
                      </ButtonV2>
                    </Show>
                  </div>
                  <nav class="genome-editor-nav" role="tablist">
                    <For each={NAV.filter((item) => item.shown?.() ?? true)}>
                      {(item) => (
                        <button
                          type="button"
                          role="tab"
                          class="genome-editor-tab"
                          data-action={`genome-tab-${item.id}`}
                          aria-selected={tab() === item.id}
                          onClick={() => {
                            setTab(item.id)
                            if (item.id === "sections") {
                              setPickedSection(undefined)
                              setPicked(undefined)
                            }
                          }}
                        >
                          {item.label()}
                        </button>
                      )}
                    </For>
                  </nav>
                </div>

                <Switch>
                  <Match when={tab() === "about"}>
                    <div class="genome-editor-pane" data-slot="genome-about">
                      <p class="genome-editor-hint">{t("settings.genome.about.about")}</p>
                      <Show when={(doc.lineage?.parents?.length ?? 0) > 0 || (doc.lineage?.generation ?? 0) > 0}>
                        <p class="genome-editor-hint" data-slot="genome-lineage">
                          {t("settings.genome.lineage", {
                            generation: doc.lineage?.generation ?? 0,
                            parents: (doc.lineage?.parents ?? []).map((parent) => parent.name).join(", ") || "—",
                          })}
                        </p>
                      </Show>
                      <Line
                        slot="genome-name"
                        label={t("settings.genome.name")}
                        value={doc.name ?? ""}
                        onChange={(value) => edit((draft) => void (draft.name = value))}
                      />
                      <Text
                        slot="genome-description"
                        label={t("settings.genome.description")}
                        value={doc.description}
                        least={2}
                        onInput={(value) => edit((draft) => void (draft.description = value))}
                      />
                      <Text
                        slot="genome-system-prompt"
                        label={t("settings.genome.systemPrompt")}
                        value={doc.system_prompt}
                        least={8}
                        hint={t("settings.genome.systemPrompt.hint")}
                        onInput={(value) => edit((draft) => void (draft.system_prompt = value))}
                      />
                    </div>
                  </Match>

                  <Match when={tab() === "train"}>
                    <div class="genome-editor-pane" data-slot="genome-train">
                      <p class="genome-editor-hint">{t("settings.genome.train.about")}</p>
                      <div class="genome-editor-row genome-editor-controls">
                        <Line
                          slot="genome-train-epochs"
                          label={t("settings.train.epochs")}
                          value={String(doc.train?.epochs ?? "")}
                          invalid={epochsNote()?.ok === false}
                          hint={
                            <>
                              <EntryNote entry={epochsNote()} least={1} most={50} /> {t("settings.train.epochs.detail")}
                            </>
                          }
                          onChange={trainNumber("epochs", 1, 50, setEpochsNote)}
                        />
                        <Line
                          slot="genome-train-no-think"
                          label={t("settings.train.plan.noThink")}
                          value={String(doc.train?.no_think ?? "")}
                          invalid={noThinkNote()?.ok === false}
                          hint={
                            <>
                              <EntryNote entry={noThinkNote()} least={0} most={50} /> {t("settings.train.plan.noThink.detail")}
                            </>
                          }
                          onChange={trainNumber("no_think", 0, 50, setNoThinkNote)}
                        />
                      </div>
                      <p class="genome-editor-hint">{t("settings.train.epochs.more")}</p>
                      <Toggle
                        data-slot="genome-train-test-after"
                        checked={doc.train?.test_after === true}
                        onChange={(on) => editTrain((train) => void (train.test_after = on))}
                      >
                        {t("settings.train.testAfter")}
                      </Toggle>
                      <p class="genome-editor-hint">{t("settings.train.testAfter.detail")}</p>
                      <Text
                        slot="genome-train-unlearn"
                        label={t("settings.train.unlearn.phrases")}
                        value={(doc.train?.unlearn ?? []).join("\n")}
                        placeholder={t("settings.train.unlearn.placeholder")}
                        hint={t("settings.train.unlearn.more")}
                        onInput={(value) =>
                          editTrain((train) => void (train.unlearn = value.trim() === "" ? [] : value.split("\n")))
                        }
                      />
                      <Toggle
                        data-slot="genome-train-erase-identity"
                        checked={doc.train?.erase_identity === true}
                        onChange={(on) => editTrain((train) => void (train.erase_identity = on))}
                      >
                        {t("settings.train.eraseIdentity")}
                      </Toggle>
                      <p class="genome-editor-hint">{t("settings.train.eraseIdentity.more")}</p>
                    </div>
                  </Match>

                  <Match when={tab() === "variables"}>
                    <div class="genome-editor-pane" data-slot="genome-variables">
                      <p class="genome-editor-hint">{t("settings.genome.variables.about")}</p>
                      <div>
                        <ButtonV2
                          variant="neutral"
                          size="small"
                          data-action="genome-names-to-variables"
                          disabled={!(names().agent?.trim() || names().user?.trim())}
                          onClick={() => void templateNames()}
                        >
                          {t("settings.genome.names.action")}
                        </ButtonV2>
                      </div>
                      <Index each={variables()}>
                        {(variable, index) => {
                          const bad = () => !VARIABLE_NAME.test(variable().name)
                          return (
                            <div class="genome-editor-card" data-slot="genome-variable">
                              <div class="genome-editor-row">
                                <TextInputV2
                                  aria-label={t("settings.genome.variable.name")}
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
                                  data-action="genome-variable-delete"
                                  onClick={() => edit((draft) => void draft.variables!.splice(index, 1))}
                                >
                                  {t("settings.genome.delete")}
                                </ButtonV2>
                              </div>
                              <Show when={variable().about}>
                                {(about) => <p class="genome-editor-hint" data-slot="genome-variable-asks">{about()}</p>}
                              </Show>
                              <Text
                                slot="genome-variable-value"
                                label={t("settings.genome.variable.value")}
                                value={variable().value}
                                onInput={(value) => edit((draft) => void (draft.variables![index]!.value = value))}
                                hint={<code>{`#<${variable().name || "NAME"}>`}</code>}
                              />
                              <Text
                                slot="genome-variable-about"
                                label={t("settings.genome.variable.about")}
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
                          data-action="genome-variable-add"
                          onClick={() =>
                            edit((draft) => void (draft.variables = [...(draft.variables ?? []), { name: "", value: "" }]))
                          }
                        >
                          {t("settings.genome.variable.add")}
                        </ButtonV2>
                      </div>
                    </div>
                  </Match>

                  <Match when={tab() === "viscerals"}>
                    <div class="genome-editor-pane" data-slot="genome-viscerals">
                      <p class="genome-editor-hint">{t("settings.genome.viscerals.about")}</p>
                      <Show
                        when={doc.viscerals}
                        fallback={
                          <div>
                            <ButtonV2 variant="neutral" size="small" data-action="genome-viscerals-start" onClick={startViscerals}>
                              {t("settings.genome.viscerals.start")}
                            </ButtonV2>
                          </div>
                        }
                      >
                        <div class="genome-editor-card" data-slot="genome-viscerals-builtin">
                          <span class="genome-editor-label">{t("settings.genome.viscerals.builtin")}</span>
                          <div class="genome-editor-flags">
                            <For each={VISCERAL_FLAGS}>
                              {(flag) => (
                                <Toggle
                                  data-slot={`genome-visceral-${flag}`}
                                  checked={doc.viscerals?.builtin?.[flag] === true}
                                  onChange={(on) =>
                                    editViscerals((viscerals) => {
                                      const builtin = (viscerals.builtin ??= {})
                                      if (on) builtin[flag] = true
                                      else delete builtin[flag]
                                    })
                                  }
                                >
                                  {t(`settings.genome.visceral.flag.${flag}`)}
                                </Toggle>
                              )}
                            </For>
                          </div>
                          <label class="genome-editor-field">
                            <span class="genome-editor-label">{t("settings.genome.viscerals.act")}</span>
                            <TextInputV2
                              data-slot="genome-visceral-act"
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

                        <span class="genome-editor-label">{t("settings.genome.viscerals.custom")}</span>
                        <VisceralCards
                          kind="custom"
                          list={doc.viscerals?.custom ?? []}
                          placeholder="press_button"
                          change={(change) => editViscerals((viscerals) => change((viscerals.custom ??= [])))}
                        />

                        <span class="genome-editor-label">{t("settings.genome.viscerals.tools")}</span>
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
                            data-action="genome-viscerals-stop"
                            onClick={() => void stopViscerals()}
                          >
                            {t("settings.genome.viscerals.stop")}
                          </ButtonV2>
                        </div>
                      </Show>
                    </div>
                  </Match>

                  <Match when={tab() === "tools"}>
                    <div class="genome-editor-pane" data-slot="genome-tools">
                      <p class="genome-editor-hint">{t("settings.genome.tools.about")}</p>
                      <ToolCards list={tools()} change={(change) => edit((draft) => change((draft.tools ??= [])))} />
                    </div>
                  </Match>

                  <Match when={tab() === "sections" && pickedSection() === undefined}>
                    <div class="genome-editor-pane" data-slot="genome-sections">
                      <p class="genome-editor-hint">{t("settings.genome.sections.about")}</p>
                      <Index each={sections()}>{(item, at) => <SectionCard at={at} item={item()} />}</Index>
                      <div class="genome-editor-row">
                        <ButtonV2 variant="neutral" size="small" data-action="genome-section-add" onClick={addSection}>
                          {t("settings.genome.section.add")}
                        </ButtonV2>
                        <ButtonV2 variant="neutral" size="small" data-action="genome-section-copy" onClick={() => void pickDonor()}>
                          {t("settings.genome.section.copy")}
                        </ButtonV2>
                      </div>
                      <Show when={donorError()}>
                        {(detail) => <p class="genome-editor-problem">{detail()}</p>}
                      </Show>
                      <Show when={donor()}>
                        {(from) => (
                          <div class="genome-editor-card" data-slot="genome-donor">
                            <span class="genome-editor-label">{t("settings.genome.section.copy.from", { file: from().file })}</span>
                            <For each={from().sections}>
                              {(offered) => (
                                <div class="genome-editor-row">
                                  <span class="genome-editor-item-text">
                                    {offered.title ?? offered.id} · {t(`settings.genome.section.kind.${kindOf(offered)}`)} ·{" "}
                                    {t("settings.genome.conversation.total", { count: offered.segments.length })}
                                  </span>
                                  <span class="genome-editor-spacer" />
                                  <ButtonV2
                                    variant="ghost"
                                    size="small"
                                    data-action="genome-section-copy-in"
                                    onClick={() => copyIn(offered)}
                                  >
                                    {t("settings.genome.section.copy.action")}
                                  </ButtonV2>
                                </div>
                              )}
                            </For>
                          </div>
                        )}
                      </Show>
                    </div>
                  </Match>

                  <Match when={tab() === "sections" && pickedSection() !== undefined && picked() === undefined}>
                    <div class="genome-editor-pane" data-slot="genome-conversations">
                      <div class="genome-editor-row">
                        <ButtonV2
                          variant="ghost"
                          size="small"
                          data-action="genome-section-back"
                          onClick={() => setPickedSection(undefined)}
                        >
                          {t("settings.genome.section.back")}
                        </ButtonV2>
                        <span class="genome-editor-number">{section()?.title ?? section()?.id}</span>
                      </div>
                      <div class="genome-editor-row">
                        <TextInputV2
                          data-slot="genome-filter"
                          value={filter()}
                          placeholder={t("settings.genome.filter")}
                          onInput={(event) => setFilter(event.currentTarget.value)}
                        />
                        <ButtonV2 variant="neutral" size="small" data-action="genome-conversation-add" onClick={addConversation}>
                          {t("settings.genome.conversation.add")}
                        </ButtonV2>
                      </div>
                      <ol class="genome-editor-list">
                        <For each={shown()}>
                          {(item) => (
                            <li>
                              <button
                                type="button"
                                class="genome-editor-item"
                                data-action="genome-conversation-open"
                                onClick={() => setPicked(item.index)}
                              >
                                <span class="genome-editor-number">{item.index + 1}</span>
                                <span class="genome-editor-item-text">
                                  {firstMateLine(item.segment) ?? t("settings.genome.conversation.empty")}
                                </span>
                                <span class="genome-editor-hint">
                                  {t("settings.genome.conversation.count", { count: turnCount(item.segment) })}
                                  {valueOf(item.segment, "by") === "model" ? ` · ${t("settings.genome.conversation.by.model")}` : ""}
                                  {valueOf(item.segment, "when") ? ` · ${valueOf(item.segment, "when")}` : ""}
                                  {valueOf(item.segment, "note") ? ` · ${valueOf(item.segment, "note")}` : ""}
                                </span>
                              </button>
                            </li>
                          )}
                        </For>
                      </ol>
                    </div>
                  </Match>

                  <Match when={tab() === "sections" && pickedSection() !== undefined && picked() !== undefined}>
                    {(() => {
                      const index = () => picked()!
                      const conversation = () => conversations()[index()]
                      return (
                        <Show when={conversation()}>
                          {(current) => (
                            <div class="genome-editor-pane" data-slot="genome-conversation">
                              <div class="genome-editor-row">
                                <ButtonV2
                                  variant="ghost"
                                  size="small"
                                  data-action="genome-conversation-back"
                                  onClick={() => setPicked(undefined)}
                                >
                                  {t("settings.genome.conversation.back", { section: section()?.title ?? section()?.id ?? "" })}
                                </ButtonV2>
                                <span class="genome-editor-number">
                                  {t("settings.genome.conversation.number", { number: index() + 1, total: conversations().length })}
                                </span>
                                <ButtonV2
                                  variant="ghost-muted"
                                  size="small"
                                  data-action="genome-conversation-duplicate"
                                  onClick={() => duplicateConversation(index())}
                                >
                                  {t("settings.genome.conversation.duplicate")}
                                </ButtonV2>
                                <ButtonV2
                                  variant="ghost-muted"
                                  size="small"
                                  data-action="genome-conversation-delete"
                                  onClick={() => void removeConversation(index())}
                                >
                                  {t("settings.genome.delete")}
                                </ButtonV2>
                              </div>
                              <div class="genome-editor-row genome-editor-controls">
                                <label class="genome-editor-field genome-editor-narrow">
                                  <span class="genome-editor-label">{t("settings.genome.conversation.by")}</span>
                                  <SelectV2<"human" | "model">
                                    appearance="inline"
                                    aria-label={t("settings.genome.conversation.by")}
                                    options={["human", "model"]}
                                    current={valueOf(current(), "by") === "model" ? "model" : "human"}
                                    value={(by) => by}
                                    label={(by) => t(`settings.genome.conversation.by.${by}`)}
                                    onSelect={(by) => by !== null && editConversation(index(), (draft) => setValue(draft, "by", by === "human" ? undefined : by))}
                                  />
                                </label>
                                <label class="genome-editor-field genome-editor-narrow">
                                  <span class="genome-editor-label">{t("settings.genome.conversation.system")}</span>
                                  <SelectV2<SystemMode>
                                    appearance="inline"
                                    aria-label={t("settings.genome.conversation.system")}
                                    options={[...SYSTEM_MODES]}
                                    current={systemModeOf(current())}
                                    value={(mode) => mode}
                                    label={(mode) => t(`settings.genome.conversation.system.${mode}`)}
                                    onSelect={(mode) => mode !== null && editConversation(index(), (draft) => setSystem(draft, mode, valueOf(draft, "system") ?? ""))}
                                  />
                                </label>
                                <Toggle
                                  data-slot="genome-conversation-literal"
                                  checked={current().includes("literal")}
                                  onChange={(on) => editConversation(index(), (draft) => setLiteral(draft, on))}
                                >
                                  {t("settings.genome.conversation.literal")}
                                </Toggle>
                              </div>
                              <Show when={systemModeOf(current()) === "own"}>
                                <Text
                                  slot="genome-conversation-system"
                                  label={t("settings.genome.conversation.systemOwn")}
                                  value={valueOf(current(), "system")}
                                  onInput={(value) => editConversation(index(), (draft) => setSystem(draft, "own", value))}
                                />
                              </Show>
                              <Line
                                slot="genome-conversation-when"
                                label={t("settings.genome.conversation.when")}
                                value={valueOf(current(), "when") ?? ""}
                                placeholder="STORY_PETS"
                                onChange={(value) => editConversation(index(), (draft) => setValue(draft, "when", value.trim()))}
                              />
                              <Index each={rowsOf(current())}>
                                {(row, position) => (
                                  <div class="genome-editor-message" data-slot="genome-row" data-role={row().tag}>
                                    <div class="genome-editor-row">
                                      <SelectV2<RowTag>
                                        appearance="inline"
                                        aria-label={t("settings.genome.row.kind")}
                                        options={[...new Set([...INSERTED_TAGS, row().tag])]}
                                        current={row().tag}
                                        value={(tag) => tag}
                                        label={(tag) => t(`settings.genome.row.short.${tag}`)}
                                        onSelect={(tag) => tag !== null && editRow(index(), row().at, tag, row().text)}
                                      />
                                      <span class="genome-editor-spacer" />
                                      <ButtonV2
                                        variant="ghost-muted"
                                        size="small"
                                        aria-label={t("settings.genome.row.up")}
                                        disabled={position === 0}
                                        onClick={() => moveRow(index(), row().at, -1)}
                                      >
                                        ↑
                                      </ButtonV2>
                                      <ButtonV2
                                        variant="ghost-muted"
                                        size="small"
                                        aria-label={t("settings.genome.row.down")}
                                        disabled={position === rowsOf(current()).length - 1}
                                        onClick={() => moveRow(index(), row().at, 1)}
                                      >
                                        ↓
                                      </ButtonV2>
                                      <ButtonV2
                                        variant="ghost-muted"
                                        size="small"
                                        data-action="genome-row-delete"
                                        onClick={() => removeRow(index(), row().at)}
                                      >
                                        {t("settings.genome.delete")}
                                      </ButtonV2>
                                    </div>
                                    <Show when={!isBare(row().tag)} fallback={<span class="genome-editor-hint">{t("settings.genome.row.nolearn")}</span>}>
                                      <Text
                                        slot="genome-row-text"
                                        label={t(`settings.genome.row.${row().tag}`)}
                                        value={row().text}
                                        placeholder={row().tag === "call" ? `${toolNames()[0] ?? "websearch"} {"query": "..."}` : undefined}
                                        onInput={(value) => editRow(index(), row().at, row().tag, value)}
                                      />
                                    </Show>
                                    <div class="genome-editor-insert">
                                      <span class="genome-editor-hint">{t("settings.genome.row.insert")}</span>
                                      <For each={INSERTED_TAGS}>
                                        {(tag) => (
                                          <ButtonV2
                                            variant="ghost"
                                            size="small"
                                            data-action={`genome-insert-${tag}`}
                                            onClick={() => insertRow(index(), row().at, tag)}
                                          >
                                            {t(`settings.genome.row.short.${tag}`)}
                                          </ButtonV2>
                                        )}
                                      </For>
                                    </div>
                                  </div>
                                )}
                              </Index>
                              <Show when={rowsOf(current()).length === 0}>
                                <div class="genome-editor-insert">
                                  <For each={INSERTED_TAGS}>
                                    {(tag) => (
                                      <ButtonV2 variant="ghost" size="small" onClick={() => insertRow(index(), current().length - 1, tag)}>
                                        {t(`settings.genome.row.short.${tag}`)}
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

                  <Match when={tab() === "epoch"}>
                    <div class="genome-editor-pane" data-slot="genome-epoch">
                      <p class="genome-editor-hint">{t("settings.genome.epoch.about")}</p>
                      <div class="genome-editor-row genome-editor-controls">
                        <Line
                          slot="genome-link-seed"
                          label={t("settings.genome.epoch.seed")}
                          value={String(doc.link?.seed ?? 1)}
                          invalid={seedNote()?.ok === false}
                          hint={
                            <>
                              <EntryNote entry={seedNote()} least={SEED_LEAST} most={SEED_MOST} />{" "}
                              {t("settings.genome.epoch.seed.hint")}
                            </>
                          }
                          onChange={(value, input) => {
                            const entry = numberEntry(value, doc.link?.seed ?? 1, SEED_LEAST, SEED_MOST, 0)
                            setSeedNote(entry.ok ? undefined : entry)
                            input.value = String(entry.value)
                            edit((draft) => void ((draft.link ??= {}).seed = entry.value))
                          }}
                        />
                        <Line
                          slot="genome-link-splice"
                          label={t("settings.genome.epoch.splice")}
                          value={String(Math.round((doc.link?.splice ?? 0) * 100))}
                          invalid={spliceNote()?.ok === false}
                          hint={
                            <>
                              <EntryNote entry={spliceNote()} least={0} most={100} />{" "}
                              {t("settings.genome.epoch.splice.hint")}
                            </>
                          }
                          onChange={(value, input) => {
                            const entry = numberEntry(value, Math.round((doc.link?.splice ?? 0) * 100), 0, 100, 0)
                            setSpliceNote(entry.ok ? undefined : entry)
                            input.value = String(entry.value)
                            edit((draft) => void ((draft.link ??= {}).splice = entry.value / 100))
                          }}
                        />
                      </div>
                      <div class="genome-editor-row genome-editor-controls">
                        <Line
                          slot="genome-epoch-date"
                          label={t("settings.genome.epoch.date")}
                          value={previewDate()}
                          placeholder="2026-12-08"
                          onChange={setPreviewDate}
                        />
                        <Line
                          slot="genome-epoch-nothink"
                          label={t("settings.genome.epoch.noThink")}
                          value={previewNoThink()}
                          placeholder={String(doc.train?.no_think ?? "")}
                          onChange={setPreviewNoThink}
                        />
                      </div>
                      <div class="genome-editor-row">
                        <ButtonV2
                          variant="neutral"
                          size="small"
                          data-action="genome-epoch-preview"
                          disabled={previewing()}
                          onClick={() => void runPreview()}
                        >
                          {t("settings.genome.epoch.preview")}
                        </ButtonV2>
                        <Show when={preview()?.jsonl}>
                          {(jsonl) => (
                            <ButtonV2
                              variant="neutral"
                              size="small"
                              data-action="genome-epoch-download"
                              onClick={() => props.client.download(`${slugOf(doc.name ?? props.agentName)}-epoch.jsonl`, jsonl())}
                            >
                              {t("settings.genome.epoch.download")}
                            </ButtonV2>
                          )}
                        </Show>
                      </div>
                      <Show when={preview()}>
                        {(result) => (
                          <div class="genome-editor-card" data-slot="genome-epoch-result">
                            <Show when={result().ok} fallback={<span class="genome-editor-problem">{result().error}</span>}>
                              <span>
                                {t("settings.genome.epoch.summary", {
                                  examples: result().examples ?? 0,
                                  spliced: result().spliced ?? 0,
                                  duplicates: result().duplicates ?? 0,
                                  withoutThinking: result().withoutThinking ?? 0,
                                  byModel: result().byModel ?? 0,
                                  germline: result().germline ?? 0,
                                })}
                              </span>
                              <For each={result().sections ?? []}>
                                {(counted) => (
                                  <span class="genome-editor-hint" data-slot="genome-epoch-section">
                                    {counted.on
                                      ? t("settings.genome.epoch.section", {
                                          title: counted.title,
                                          linked: counted.linked,
                                          conversations: counted.conversations,
                                        })
                                      : t("settings.genome.epoch.section.off", { title: counted.title })}
                                  </span>
                                )}
                              </For>
                              <For each={result().warnings ?? []}>
                                {(warning) => (
                                  <span data-level={warning.level} class={CHECK_TONE[warning.level]}>
                                    {warning.text}
                                  </span>
                                )}
                              </For>
                            </Show>
                          </div>
                        )}
                      </Show>
                    </div>
                  </Match>

                  <Match when={tab() === "family"}>
                    <div class="genome-editor-pane" data-slot="genome-family">
                      <p class="genome-editor-hint">{t("settings.genome.family.about")}</p>
                      <div class="genome-editor-row">
                        <span class="genome-editor-item-text" data-slot="genome-family-partner">
                          {partner() === "" ? t("settings.genome.family.partner.none") : partner()}
                        </span>
                        <ButtonV2 variant="neutral" size="small" data-action="genome-family-partner" onClick={() => void pickPartner()}>
                          {t("settings.genome.family.partner")}
                        </ButtonV2>
                      </div>
                      <div class="genome-editor-row genome-editor-controls">
                        <Line
                          slot="genome-family-name"
                          label={t("settings.genome.family.name")}
                          value={childName()}
                          onChange={setChildName}
                        />
                        <Line
                          slot="genome-family-seed"
                          label={t("settings.genome.family.seed")}
                          value={childSeed()}
                          onChange={setChildSeed}
                        />
                      </div>
                      <div>
                        <ButtonV2
                          variant="neutral"
                          size="small"
                          data-action="genome-family-make"
                          disabled={breeding() || partner() === "" || childName().trim() === ""}
                          onClick={() => void makeChild()}
                        >
                          {t("settings.genome.family.make")}
                        </ButtonV2>
                      </div>
                      <Show when={child()}>
                        {(made) => (
                          <p class={made().ok ? "genome-editor-hint" : "genome-editor-problem"} data-slot="genome-family-result">
                            {made().ok
                              ? t("settings.genome.family.made", {
                                  name: made().name ?? "",
                                  generation: made().generation ?? 0,
                                  conversations: made().conversations ?? 0,
                                  file: made().file ?? "",
                                })
                              : made().error}
                          </p>
                        )}
                      </Show>
                    </div>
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
