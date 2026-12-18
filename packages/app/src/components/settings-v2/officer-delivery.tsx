import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { Emotion } from "@novaclaw/core/emotion"
import { Touch } from "@novaclaw/core/visceral/touch"
import { Act } from "@novaclaw/core/visceral/act"
import type { Diary } from "@novaclaw/core/diary"
import * as DiaryWords from "@novaclaw/core/diary/words"
import * as DiaryExtract from "@novaclaw/core/diary/extract"
import { useConfirm } from "@/components/dialog-confirm"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { type Component, For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import {
  avatarAsPng,
  downloadEmotionSet,
  emotionFacesStatus,
  forgetEmotionFaces,
  startEmotionFaces,
  uploadEmotionSet,
} from "@/utils/emotion-faces"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { instanceFetch, instanceLocated } from "@/utils/instance-fetch"
import { createSettledResource } from "@/utils/settled-resource"
import { currentEmotion, type SpokenCandidate } from "@/utils/reply-voice"
import { JSON_FILE, saveFile } from "@/utils/save-file"
import { showToast } from "@/utils/toast"
import { SettingsExplainV2 } from "./explain"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"

type Patch = {
  emotionSynonyms?: Record<string, string>
  visualDelivery?: boolean
  emojiReactions?: boolean
  touchDelivery?: boolean
  touchArrival?: Touch.Arrival
  worldActions?: readonly string[]
  visceralMode?: boolean
  visceralDiary?: boolean
  visceralReminders?: boolean
  visceralMessenger?: boolean
  visceralBlockOperator?: boolean
  visceralSound?: boolean
  visceralTools?: boolean
  soundAutoplay?: boolean
  diaryPageChars?: number
  diaryKeywordsMin?: number
  diaryKeywordsMax?: number
  emotions?: boolean
  toolClock?: boolean
  wakeFeeling?: boolean
  wakeMinutes?: number
  wakeClock?: boolean
  newDayFeeling?: boolean
  perplexity?: boolean
  perplexityThreshold?: number
  perplexitySelfAssess?: boolean
  geneStatistics?: boolean
}

export const usePersist = (agentID: () => string, onChanged?: () => void) => {
  const serverSync = useServerSync()
  const global = useGlobal()
  const server = useServer()
  const language = useLanguage()
  return (patch: Patch) =>
    serverSync()
      .updateConfig({ agents: { [agentID()]: patch } } as never)
      .then(() => {
        const current = server.current
        if (current) global.ensureServerCtx(current).agents.refetch()
        onChanged?.()
      })
      .catch((error: unknown) =>
        showToast({
          variant: "error",
          title: language.t("officer.voice.toast.failed"),
          description: error instanceof Error ? error.message : String(error),
        }),
      )
}

const fileStem = (name: string) => name.replace(/[^\w.-]+/g, "_")

export const OfficerVisualDelivery: Component<{
  agentID: string
  name?: () => string | undefined
  config: () => Record<string, unknown> | undefined
  onChanged?: () => void
}> = (props) => {
  const language = useLanguage()
  const server = useServer()
  const serverSync = useServerSync()
  const persist = usePersist(() => props.agentID, props.onChanged)
  const enabled = () => props.config()?.["visualDelivery"] === true

  const sessionOf = () =>
    (Object.values(serverSync().session?.data?.info ?? {}) as { id: string; agent?: string; location?: { directory?: string } }[])
      .filter((session) => session.agent === props.agentID)
      .sort((left, right) => (left.id === `ses_${props.agentID}` ? -1 : right.id === `ses_${props.agentID}` ? 1 : 0))[0]
  const [emotion] = createSettledResource(
    () => (enabled() ? sessionOf() : undefined),
    async (session) => {
      const connection = server.current
      if (!connection?.http) return undefined
      const loaded = serverSync().nativeMessages?.messages(session.id)
      if (loaded !== undefined) return currentEmotion(loaded as readonly SpokenCandidate[])
      const answer = await instanceFetch<{ data?: unknown[] } | unknown[]>(connection.http, {
        route: `api/session/${encodeURIComponent(session.id)}/message`,
        query: { limit: "20", order: "desc" },
        ...(session.location?.directory ? { directory: session.location.directory, directoryVia: "header" as const } : {}),
        timeoutMs: 15_000,
      })
      const list = (Array.isArray(answer) ? answer : (answer?.data ?? [])) as SpokenCandidate[]
      return currentEmotion([...list].reverse())
    },
  )
  const live = () => {
    const session = sessionOf()
    const loaded = session ? serverSync().nativeMessages?.messages(session.id) : undefined
    const felt = loaded !== undefined ? currentEmotion(loaded as readonly SpokenCandidate[]) : emotion()
    return felt === undefined ? undefined : (Emotion.resolve(felt)?.name ?? felt)
  }

  const [subject, setSubject] = createSignal("woman")
  const [starting, setStarting] = createSignal(false)
  const [faces, { refetch: refetchFaces }] = createSettledResource(
    () => (enabled() ? server.current?.http : undefined),
    (http) => emotionFacesStatus(http, props.agentID).catch(() => undefined),
  )
  createEffect(() => {
    if (faces()?.running !== true) return
    const timer = setInterval(() => void refetchFaces(), 3_000)
    onCleanup(() => clearInterval(timer))
  })
  createEffect((wasRunning: boolean) => {
    const running = faces()?.running === true
    const http = server.current?.http
    if (wasRunning && !running && http) forgetEmotionFaces(http, props.agentID)
    return running
  }, false)
  const pregenerate = async () => {
    const http = server.current?.http
    if (!http || starting()) return
    setStarting(true)
    try {
      const avatar = await avatarAsPng(http, props.agentID)
      await startEmotionFaces(http, props.agentID, avatar, { name: props.name?.(), subject: subject() })
      await refetchFaces()
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("officer.delivery.visual.faces.failed"),
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setStarting(false)
    }
  }
  let setPicker: HTMLInputElement | undefined
  const uploadSet = async (file: File | undefined) => {
    const http = server.current?.http
    if (!http || !file || starting()) return
    setStarting(true)
    try {
      await uploadEmotionSet(http, props.agentID, new Uint8Array(await file.arrayBuffer()))
      forgetEmotionFaces(http, props.agentID)
      await refetchFaces()
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("officer.delivery.visual.faces.upload.failed"),
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setStarting(false)
      if (setPicker) setPicker.value = ""
    }
  }
  const saveSet = async () => {
    const http = server.current?.http
    if (!http) return
    try {
      saveFile(`${fileStem(props.name?.() ?? props.agentID)}.emotions.zip`, await downloadEmotionSet(http, props.agentID))
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("officer.delivery.visual.faces.upload.failed"),
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }
  const facesLine = () => {
    const status = faces()
    if (status?.running === true)
      return language.t("officer.delivery.visual.faces.running", { done: String(status.done), total: String(status.total) })
    if (status?.error) return status.error
    return (status?.faces.length ?? 0) > 0
      ? language.t("officer.delivery.visual.faces.ready", { count: String(status!.faces.length) })
      : language.t("officer.delivery.visual.faces.none")
  }

  return (
    <div class="settings-v2-section">
      <h3 class="settings-v2-section-title">{language.t("officer.delivery.visual.title")}</h3>
      <SettingsListV2>
        <SettingsRowV2
          title={language.t("officer.delivery.visual.row.title")}
          description={language.t("officer.delivery.visual.row.description")}
          info={language.t("officer.delivery.visual.row.more")}
        >
          <Switch
            data-action="officer-visual-delivery"
            checked={enabled()}
            onChange={(checked) => void persist({ visualDelivery: checked })}
          />
        </SettingsRowV2>
        <Show when={enabled()}>
          <SettingsRowV2
            title={language.t("officer.delivery.visual.now.title")}
            description={language.t("officer.delivery.visual.now.description")}
          >
            <span data-slot="officer-current-emotion" class="text-sm text-v2-text-text-base">
              {live() ?? language.t("officer.delivery.visual.now.none")}
            </span>
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("officer.delivery.visual.faces.title")}
            description={language.t("officer.delivery.visual.faces.description")}
            info={language.t("officer.delivery.visual.faces.more")}
          >
            <div class="flex flex-wrap items-center justify-end gap-2">
              <span data-slot="officer-emotion-faces" class="text-sm text-v2-text-text-muted">
                {facesLine()}
              </span>
              <TextInputV2
                data-action="officer-emotion-subject"
                aria-label={language.t("officer.delivery.visual.faces.subject")}
                title={language.t("officer.delivery.visual.faces.subject")}
                class="w-28"
                value={subject()}
                onInput={(event: InputEvent & { currentTarget: HTMLInputElement }) => setSubject(event.currentTarget.value)}
              />
              <ButtonV2
                data-action="officer-pregenerate-emotions"
                disabled={starting() || faces()?.running === true}
                onClick={() => void pregenerate()}
              >
                {(faces()?.faces.length ?? 0) > 0
                  ? language.t("officer.delivery.visual.faces.again")
                  : language.t("officer.delivery.visual.faces.start")}
              </ButtonV2>
              <input
                ref={(element) => (setPicker = element)}
                type="file"
                accept=".zip,application/zip"
                class="hidden"
                data-action="officer-emotion-set-file"
                onChange={(event) => void uploadSet(event.currentTarget.files?.[0])}
              />
              <ButtonV2
                variant="neutral"
                data-action="officer-upload-emotion-set"
                title={language.t("officer.delivery.visual.faces.upload.hint")}
                disabled={starting() || faces()?.running === true}
                onClick={() => setPicker?.click()}
              >
                {language.t("officer.delivery.visual.faces.upload")}
              </ButtonV2>
              <Show when={(faces()?.faces.length ?? 0) > 0}>
                <ButtonV2
                  variant="neutral"
                  data-action="officer-save-emotion-set"
                  title={language.t("officer.delivery.visual.faces.save.hint")}
                  onClick={() => void saveSet()}
                >
                  {language.t("officer.delivery.visual.faces.save")}
                </ButtonV2>
              </Show>
            </div>
          </SettingsRowV2>
        </Show>
      </SettingsListV2>
    </div>
  )
}

export const synonymRows = (raw: unknown): { word: string; state: string }[] =>
  Object.entries(Emotion.synonymsOf(raw)).map(([word, state]) => ({ word, state }))

export const synonymMap = (rows: readonly { word: string; state: string }[]): Record<string, string> =>
  Emotion.synonymsOf(Object.fromEntries(rows.filter((row) => row.word.trim() !== "").map((row) => [row.word, row.state])))

export const OfficerEmotionWords: Component<{
  agentID: string
  config: () => Record<string, unknown> | undefined
  onChanged?: () => void
}> = (props) => {
  const language = useLanguage()
  const persist = usePersist(() => props.agentID, props.onChanged)
  const [rows, setRows] = createSignal(synonymRows(props.config()?.["emotionSynonyms"]))
  const states = Emotion.felt.filter((state) => state.kind === "feeling").map((state) => state.id)
  const save = (next: { word: string; state: string }[]) => {
    setRows(next)
    void persist({ emotionSynonyms: synonymMap(next) })
  }
  const builtIn = Object.entries(Emotion.DEFAULT_SYNONYMS)
    .map(([word, state]) => `${word} → ${Emotion.byId(state)?.name ?? state}`)
    .join(", ")
  return (
    <div class="settings-v2-section" data-section="emotion-words">
      <h3 class="settings-v2-section-title inline-flex items-center gap-1.5">
        {language.t("officer.delivery.words.title")}
        <SettingsExplainV2 label={language.t("officer.delivery.words.title")}>
          <div data-slot="emotion-words-help" class="flex max-w-[22rem] flex-col gap-1.5 text-[12px] leading-4">
            <p>{language.t("officer.delivery.words.description")}</p>
            <p class="text-v2-text-text-muted">{language.t("officer.delivery.words.builtIn", { list: builtIn })}</p>
          </div>
        </SettingsExplainV2>
      </h3>
      <SettingsListV2>
        <For each={rows()}>
          {(row, index) => (
            <div data-slot="emotion-word" class="flex items-center gap-2 px-3 py-2">
              <TextInputV2
                data-action="officer-emotion-word"
                aria-label={language.t("officer.delivery.words.word")}
                class="w-40"
                placeholder={language.t("officer.delivery.words.placeholder")}
                value={row.word}
                onChange={(event: Event & { currentTarget: HTMLInputElement }) =>
                  save(rows().map((item, at) => (at === index() ? { ...item, word: event.currentTarget.value } : item)))
                }
              />
              <span class="text-v2-text-text-faint">→</span>
              <SelectV2
                appearance="inline"
                data-action="officer-emotion-word-state"
                options={states}
                current={row.state}
                placement="bottom-start"
                gutter={6}
                value={(option) => option}
                label={(option) => Emotion.byId(option)?.name ?? option}
                onSelect={(option) =>
                  option && save(rows().map((item, at) => (at === index() ? { ...item, state: option } : item)))
                }
              />
              <span class="flex-1" />
              <button
                type="button"
                data-action="officer-emotion-word-remove"
                class="rounded px-2 py-1 text-[12px] text-v2-text-text-muted hover:bg-v2-background-bg-layer-01"
                onClick={() => save(rows().filter((_, at) => at !== index()))}
              >
                {language.t("officer.delivery.words.remove")}
              </button>
            </div>
          )}
        </For>
      </SettingsListV2>
      <button
        type="button"
        data-action="officer-emotion-word-add"
        class="mt-2 rounded-md px-2 py-1 text-[12px] text-v2-text-text-muted hover:bg-v2-background-bg-layer-01"
        onClick={() => setRows([...rows(), { word: "", state: "happy" }])}
      >
        + {language.t("officer.delivery.words.add")}
      </button>
    </div>
  )
}

export const OfficerEmojiDelivery: Component<{
  agentID: string
  config: () => Record<string, unknown> | undefined
  onChanged?: () => void
}> = (props) => {
  const language = useLanguage()
  const persist = usePersist(() => props.agentID, props.onChanged)
  return (
    <div class="settings-v2-section">
      <h3 class="settings-v2-section-title">{language.t("officer.delivery.emoji.title")}</h3>
      <SettingsListV2>
        <SettingsRowV2
          title={language.t("officer.delivery.emoji.row.title")}
          description={language.t("officer.delivery.emoji.row.description")}
          info={language.t("officer.delivery.emoji.row.more")}
        >
          <Switch
            data-action="officer-emoji-reactions"
            checked={props.config()?.["emojiReactions"] === true}
            onChange={(checked) => void persist({ emojiReactions: checked })}
          />
        </SettingsRowV2>
      </SettingsListV2>
    </div>
  )
}

export const OfficerTouchDelivery: Component<{
  agentID: string
  config: () => Record<string, unknown> | undefined
  onChanged?: () => void
}> = (props) => {
  const language = useLanguage()
  const persist = usePersist(() => props.agentID, props.onChanged)
  return (
    <div class="settings-v2-section">
      <h3 class="settings-v2-section-title">{language.t("officer.delivery.touch.title")}</h3>
      <SettingsListV2>
        <SettingsRowV2
          title={language.t("officer.delivery.touch.row.title")}
          description={language.t("officer.delivery.touch.row.description")}
          info={language.t("officer.delivery.touch.row.more")}
        >
          <Switch
            data-action="officer-touch-delivery"
            checked={props.config()?.["touchDelivery"] === true}
            onChange={(checked) => void persist({ touchDelivery: checked })}
          />
        </SettingsRowV2>
      </SettingsListV2>
    </div>
  )
}

const diaryRoute = (agentID: string) => `api/agent/${encodeURIComponent(agentID)}/diary`

export const OfficerDiary: Component<{
  agentID: string
  name?: () => string | undefined
  operator: () => string
  config: () => Record<string, unknown> | undefined
  onChanged?: () => void
}> = (props) => {
  const language = useLanguage()
  const server = useServer()
  const confirm = useConfirm()
  const persist = usePersist(() => props.agentID, props.onChanged)
  const visceral = () => props.config()?.["visceralMode"] === true
  const on = () => props.config()?.["visceralDiary"] !== false
  const caps = () => DiaryWords.capsOf(props.config() ?? {})
  const keywords = () => DiaryExtract.keywordsOf(props.config() ?? {})
  let picker: HTMLInputElement | undefined
  const [diary, { refetch }] = createSettledResource(
    () => server.current?.http,
    (http) => instanceLocated<Diary.Exported>(http, { route: diaryRoute(props.agentID), timeoutMs: 30_000 }),
  )
  const pages = () => diary()?.pages.length ?? 0
  const failed = (error: unknown) =>
    showToast({
      variant: "error",
      title: language.t("officer.diary.failed"),
      description: error instanceof Error ? error.message : String(error),
    })
  const save = async () => {
    const http = server.current?.http
    if (!http) return
    try {
      const file = await instanceLocated<Diary.Exported>(http, { route: diaryRoute(props.agentID), timeoutMs: 30_000 })
      saveFile(`${fileStem(props.name?.() ?? props.agentID)}.diary.json`, JSON.stringify(file, null, 2), JSON_FILE)
    } catch (error) {
      failed(error)
    }
  }
  const load = async (picked: File | undefined) => {
    const http = server.current?.http
    if (picker) picker.value = ""
    if (!http || !picked) return
    try {
      const file = JSON.parse(await picked.text()) as Diary.Exported
      const count = Array.isArray(file?.pages) ? file.pages.length : 0
      const agreed = await confirm({
        title: language.t("officer.diary.import.confirm.title"),
        description: language.t("officer.diary.import.confirm.description", { count: String(count) }),
        confirmLabel: language.t("officer.diary.import"),
        destructive: true,
      })
      if (!agreed) return
      const done = await instanceLocated<{ imported: number; skipped: number }>(http, {
        method: "PUT",
        route: diaryRoute(props.agentID),
        body: file,
        timeoutMs: 60_000,
      })
      await refetch()
      showToast({
        variant: "success",
        title: language.t("officer.diary.import.done", { imported: String(done.imported), skipped: String(done.skipped) }),
      })
    } catch (error) {
      failed(error)
    }
  }
  const erase = async () => {
    const http = server.current?.http
    if (!http) return
    const agreed = await confirm({
      title: language.t("officer.diary.erase.confirm.title"),
      description: language.t("officer.diary.erase.confirm.description", { count: String(pages()) }),
      confirmLabel: language.t("officer.diary.erase"),
      destructive: true,
    })
    if (!agreed) return
    try {
      const done = await instanceLocated<{ erased: number }>(http, {
        method: "DELETE",
        route: diaryRoute(props.agentID),
        timeoutMs: 60_000,
      })
      await refetch()
      showToast({ variant: "success", title: language.t("officer.diary.erase.done", { count: String(done.erased) }) })
    } catch (error) {
      failed(error)
    }
  }
  const numberOf = (text: string, least = 1): number | undefined => {
    const parsed = Number.parseInt(text, 10)
    return Number.isFinite(parsed) && parsed >= least ? parsed : undefined
  }
  return (
    <div class="settings-v2-section">
      <h3 class="settings-v2-section-title">{language.t("officer.diary.title")}</h3>
      <SettingsListV2>
        <SettingsRowV2
          title={language.t("officer.diary.row.title")}
          description={language.t(visceral() ? "officer.diary.row.description" : "officer.diary.row.needsViscerals")}
          info={language.t("officer.diary.row.more", { operator: props.operator() })}
        >
          <Switch
            data-action="officer-visceral-diary"
            checked={on()}
            onChange={(checked) => void persist({ visceralDiary: checked })}
          />
        </SettingsRowV2>
        <Show when={on()}>
          <SettingsRowV2
            title={language.t("officer.diary.chars.title")}
            description={language.t("officer.diary.chars.description")}
            info={language.t("officer.diary.chars.more")}
          >
            <TextInputV2
              data-action="officer-diary-chars"
              aria-label={language.t("officer.diary.chars.title")}
              class="w-24"
              inputmode="numeric"
              value={String(caps().chars)}
              onChange={(event: Event & { currentTarget: HTMLInputElement }) => {
                const chosen = numberOf(event.currentTarget.value)
                if (chosen !== undefined) void persist({ diaryPageChars: DiaryWords.capsOf({ diaryPageChars: chosen }).chars })
              }}
            />
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("officer.diary.keywords.title")}
            description={language.t("officer.diary.keywords.description")}
            info={language.t("officer.diary.keywords.more")}
          >
            <div class="flex items-center gap-2">
              <TextInputV2
                data-action="officer-diary-keywords-min"
                aria-label={language.t("officer.diary.keywords.min")}
                class="w-16"
                inputmode="numeric"
                value={String(keywords().min)}
                onChange={(event: Event & { currentTarget: HTMLInputElement }) => {
                  const chosen = numberOf(event.currentTarget.value, 0)
                  if (chosen === undefined) return
                  const next = DiaryExtract.keywordsOf({ diaryKeywordsMin: chosen, diaryKeywordsMax: Math.max(chosen, keywords().max) })
                  void persist({ diaryKeywordsMin: next.min, diaryKeywordsMax: next.max })
                }}
              />
              <span class="text-sm text-v2-text-text-muted">{language.t("officer.diary.keywords.to")}</span>
              <TextInputV2
                data-action="officer-diary-keywords-max"
                aria-label={language.t("officer.diary.keywords.max")}
                class="w-16"
                inputmode="numeric"
                value={String(keywords().max)}
                onChange={(event: Event & { currentTarget: HTMLInputElement }) => {
                  const chosen = numberOf(event.currentTarget.value, 0)
                  if (chosen === undefined) return
                  const next = DiaryExtract.keywordsOf({ diaryKeywordsMin: Math.min(chosen, keywords().min), diaryKeywordsMax: chosen })
                  void persist({ diaryKeywordsMin: next.min, diaryKeywordsMax: next.max })
                }}
              />
            </div>
          </SettingsRowV2>
        </Show>
        <SettingsRowV2
          title={language.t("officer.diary.file.title")}
          description={language.t("officer.diary.file.description")}
          info={language.t("officer.diary.file.more")}
        >
          <div class="flex flex-wrap items-center justify-end gap-2">
            <span data-slot="officer-diary-count" class="text-sm text-v2-text-text-muted">
              {language.t("officer.diary.count", { count: String(pages()) })}
            </span>
            <input
              ref={(element) => (picker = element)}
              type="file"
              accept=".json,application/json"
              class="hidden"
              data-action="officer-diary-file"
              onChange={(event) => void load(event.currentTarget.files?.[0])}
            />
            <ButtonV2 variant="neutral" data-action="officer-diary-import" onClick={() => picker?.click()}>
              {language.t("officer.diary.import")}
            </ButtonV2>
            <ButtonV2 variant="neutral" data-action="officer-diary-export" onClick={() => void save()}>
              {language.t("officer.diary.export")}
            </ButtonV2>
          </div>
        </SettingsRowV2>
        <SettingsRowV2 title={language.t("officer.diary.erase.title")} description={language.t("officer.diary.erase.description")}>
          <ButtonV2 variant="neutral" data-action="officer-diary-erase" disabled={pages() === 0} onClick={() => void erase()}>
            {language.t("officer.diary.erase")}
          </ButtonV2>
        </SettingsRowV2>
      </SettingsListV2>
    </div>
  )
}

export const OfficerVisceralMode: Component<{
  agentID: string
  name?: () => string | undefined
  config: () => Record<string, unknown> | undefined
  onChanged?: () => void
}> = (props) => {
  const language = useLanguage()
  const persist = usePersist(() => props.agentID, props.onChanged)
  return (
    <div class="flex flex-col gap-6">
    <div class="settings-v2-section">
      <h3 class="settings-v2-section-title">{language.t("officer.viscerals.title")}</h3>
      <SettingsListV2>
        <SettingsRowV2
          title={language.t("officer.viscerals.row.title")}
          description={language.t("officer.viscerals.row.description")}
          info={language.t("officer.viscerals.row.more")}
        >
          <Switch
            data-action="officer-visceral-mode"
            checked={props.config()?.["visceralMode"] === true}
            onChange={(checked) => void persist({ visceralMode: checked })}
          />
        </SettingsRowV2>
        <Show when={props.config()?.["visceralMode"] === true}>
          <SettingsRowV2
            title={language.t("officer.viscerals.tools.title")}
            description={language.t("officer.viscerals.tools.description")}
            info={language.t("officer.viscerals.tools.more")}
          >
            <Switch
              data-action="officer-visceral-tools"
              checked={props.config()?.["visceralTools"] === true}
              onChange={(checked) => void persist({ visceralTools: checked })}
            />
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("officer.viscerals.reminders.title")}
            description={language.t("officer.viscerals.reminders.description")}
            info={language.t("officer.viscerals.reminders.more")}
          >
            <Switch
              data-action="officer-visceral-reminders"
              checked={props.config()?.["visceralReminders"] !== false}
              onChange={(checked) => void persist({ visceralReminders: checked })}
            />
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("officer.viscerals.messenger.title")}
            description={language.t("officer.viscerals.messenger.description")}
            info={language.t("officer.viscerals.messenger.more")}
          >
            <Switch
              data-action="officer-visceral-messenger"
              checked={props.config()?.["visceralMessenger"] === true}
              onChange={(checked) => void persist({ visceralMessenger: checked })}
            />
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("officer.viscerals.blockOperator.title")}
            description={language.t("officer.viscerals.blockOperator.description")}
            info={language.t("officer.viscerals.blockOperator.more")}
          >
            <Switch
              data-action="officer-visceral-block-operator"
              checked={props.config()?.["visceralBlockOperator"] === true}
              onChange={(checked) => void persist({ visceralBlockOperator: checked })}
            />
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("officer.viscerals.sound.title")}
            description={language.t("officer.viscerals.sound.description")}
            info={language.t("officer.viscerals.sound.more")}
          >
            <Switch
              data-action="officer-visceral-sound"
              checked={props.config()?.["visceralSound"] !== false}
              onChange={(checked) => void persist({ visceralSound: checked })}
            />
          </SettingsRowV2>
          <Show when={props.config()?.["visceralSound"] !== false}>
            <SettingsRowV2
              title={language.t("officer.viscerals.soundAutoplay.title")}
              description={language.t("officer.viscerals.soundAutoplay.description")}
              info={language.t("officer.viscerals.soundAutoplay.more")}
            >
              <Switch
                data-action="officer-sound-autoplay"
                checked={props.config()?.["soundAutoplay"] !== false}
                onChange={(checked) => void persist({ soundAutoplay: checked })}
              />
            </SettingsRowV2>
          </Show>
          <SettingsRowV2
            title={language.t("officer.viscerals.world.title")}
            description={language.t("officer.viscerals.world.description")}
            info={language.t("officer.viscerals.world.more")}
          >
            <TextInputV2
              data-action="officer-world-actions"
              aria-label={language.t("officer.viscerals.world.title")}
              class="w-56"
              placeholder={language.t("officer.viscerals.world.placeholder")}
              value={Act.verbs(props.config()?.["worldActions"]).join(", ")}
              onChange={(event: Event & { currentTarget: HTMLInputElement }) =>
                void persist({ worldActions: Act.written(event.currentTarget.value) })
              }
            />
          </SettingsRowV2>
        </Show>
      </SettingsListV2>
    </div>
    </div>
  )
}
