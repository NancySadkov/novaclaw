import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { Emotion } from "@novaclaw/core/emotion"
import { VisceralScan } from "@novaclaw/core/visceral/scan"
import { Touch } from "@novaclaw/core/visceral/touch"
import { Act } from "@novaclaw/core/visceral/act"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { type Component, Show, createEffect, createSignal, onCleanup } from "solid-js"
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
import { instanceFetch } from "@/utils/instance-fetch"
import { createSettledResource } from "@/utils/settled-resource"
import { currentEmotion, type SpokenCandidate } from "@/utils/reply-voice"
import { showToast } from "@/utils/toast"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"

type Patch = {
  visualDelivery?: boolean
  emojiReactions?: boolean
  touchDelivery?: boolean
  touchArrival?: Touch.Arrival
  worldActions?: readonly string[]
  visceralMode?: boolean
  visceralSyntax?: VisceralScan.Style
  visceralMark?: string
}

const usePersist = (agentID: () => string, onChanged?: () => void) => {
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
      const url = URL.createObjectURL(await downloadEmotionSet(http, props.agentID))
      const link = document.createElement("a")
      link.href = url
      link.download = `${(props.name?.() ?? props.agentID).replace(/[^\w.-]+/g, "_")}.emotions.zip`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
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

export const OfficerVisceralMode: Component<{
  agentID: string
  config: () => Record<string, unknown> | undefined
  onChanged?: () => void
}> = (props) => {
  const language = useLanguage()
  const persist = usePersist(() => props.agentID, props.onChanged)
  const notation = () => VisceralScan.syntaxOf(props.config()?.["visceralSyntax"], props.config()?.["visceralMark"])
  return (
    <div class="settings-v2-section">
      <h3 class="settings-v2-section-title">{language.t("officer.mind.visceral.title")}</h3>
      <SettingsListV2>
        <SettingsRowV2
          title={language.t("officer.mind.visceral.row.title")}
          description={language.t("officer.mind.visceral.row.description")}
          info={language.t("officer.mind.visceral.row.more")}
        >
          <Switch
            data-action="officer-visceral-mode"
            checked={props.config()?.["visceralMode"] === true}
            onChange={(checked) => void persist({ visceralMode: checked })}
          />
        </SettingsRowV2>
        <Show when={props.config()?.["visceralMode"] === true}>
          <SettingsRowV2
            title={language.t("officer.mind.visceral.syntax.title")}
            description={language.t("officer.mind.visceral.syntax.description")}
            info={language.t("officer.mind.visceral.syntax.more")}
          >
            <SelectV2
              appearance="inline"
              data-action="officer-visceral-syntax"
              options={[...VisceralScan.SYNTAXES]}
              current={notation().style}
              placement="bottom-end"
              gutter={6}
              value={(option) => option}
              label={(option) =>
                `${language.t(`officer.mind.visceral.syntax.${option}`)}  ${VisceralScan.write(
                  VisceralScan.syntaxOf(option, notation().mark),
                  "emotion",
                  ["lovestruck"],
                )}`
              }
              onSelect={(option) =>
                option &&
                void persist({ visceralSyntax: option, visceralMark: VisceralScan.syntaxOf(option, notation().mark).mark })
              }
            />
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("officer.mind.visceral.mark.title")}
            description={language.t("officer.mind.visceral.mark.description")}
            info={language.t("officer.mind.visceral.mark.more")}
          >
            <SelectV2
              appearance="inline"
              data-action="officer-visceral-mark"
              options={[...VisceralScan.marksFor(notation().style)]}
              current={notation().mark}
              placement="bottom-end"
              gutter={6}
              value={(option) => option}
              label={(option) =>
                `${option === "" ? language.t("officer.mind.visceral.mark.none") : option}  ${VisceralScan.write(
                  { style: notation().style, mark: option },
                  "emotion",
                  ["lovestruck"],
                )}`
              }
              onSelect={(option) => option !== undefined && option !== null && void persist({ visceralMark: option })}
            />
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("officer.mind.visceral.arrival.title")}
            description={language.t("officer.mind.visceral.arrival.description")}
            info={language.t("officer.mind.visceral.arrival.more")}
          >
            <SelectV2
              appearance="inline"
              data-action="officer-touch-arrival"
              options={[...Touch.ARRIVALS]}
              current={Touch.arrivalOf(props.config()?.["touchArrival"])}
              placement="bottom-end"
              gutter={6}
              value={(option) => option}
              label={(option) => language.t(`officer.mind.visceral.arrival.${option}`)}
              onSelect={(option) => option && void persist({ touchArrival: option })}
            />
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("officer.mind.visceral.world.title")}
            description={language.t("officer.mind.visceral.world.description")}
            info={language.t("officer.mind.visceral.world.more")}
          >
            <TextInputV2
              data-action="officer-world-actions"
              aria-label={language.t("officer.mind.visceral.world.title")}
              class="w-56"
              placeholder={language.t("officer.mind.visceral.world.placeholder")}
              value={Act.verbs(props.config()?.["worldActions"]).join(", ")}
              onChange={(event: Event & { currentTarget: HTMLInputElement }) =>
                void persist({ worldActions: Act.written(event.currentTarget.value) })
              }
            />
          </SettingsRowV2>
        </Show>
      </SettingsListV2>
    </div>
  )
}
