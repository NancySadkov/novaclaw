import type { SessionV2Info as Session } from "@novaclaw/sdk/v2/client"
import { showToast } from "@/utils/toast"
import { base64Encode } from "@novaclaw/core/util/encode"
import { Binary } from "@novaclaw/core/util/binary"
import { useNavigate, useSearchParams } from "@solidjs/router"
import { type Accessor } from "solid-js"
import { useTabs } from "@/context/tabs"
import { useServer } from "@/context/server"
import { useServerSync, type ServerSync } from "@/context/server-sync"
import { forgetGoneSession } from "@/context/session-gone"
import { isSessionNotFoundError } from "@/utils/server-errors"
import { OPTIMISTIC_METADATA_KEY } from "@/context/global-sync/message-v2-store"
import { kickPendingPrompts } from "@/utils/session-pending-api"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import {
  useLocal,
  type FeatureChoices,
  type PermissionMode,
  type SessionModeChoice,
  type StrictChoice,
} from "@/context/local"
import { type ContextItem, type ImageAttachmentPart, type Prompt, type usePrompt } from "@/context/prompt"
import { useSDK, type DirectorySDK } from "@/context/sdk"
import { useSync, type DirectorySync } from "@/context/sync"
import { Identifier } from "@/utils/id"
import type { SessionFeatureName } from "@/utils/fs-api"
import { Worktree as WorktreeState } from "@/utils/worktree"
import { buildPrompt } from "./build-request-parts"
import { setCursorPosition } from "./editor-dom"
import { ScopedKey } from "@/utils/server-scope"
import { sameDirectory } from "@/utils/path-key"
import { createPromptSubmissionState } from "./submission-state"
import { pushStopLedger } from "./stop-ledger"
import { errorMessage as layoutErrorMessage } from "@/pages/layout/helpers"

type PendingPrompt = {
  abort: AbortController
  cleanup: VoidFunction
}

const pending = new Map<string, PendingPrompt>()

const DRAFT_FEATURES = {
  quality: true,
  affective: true,
  thinkingBudget: true,
  surgicalEdits: true,
  askBeforeChanges: true,
  safeMode: true,
  contextBudget: true,
  shortChat: true,
} satisfies Record<SessionFeatureName, true>

export const DRAFT_FEATURE_NAMES = Object.keys(DRAFT_FEATURES) as readonly SessionFeatureName[]

export type NewSessionDraft = {
  permissionMode: PermissionMode
  strict: StrictChoice | undefined
  features: FeatureChoices | undefined
  mode: SessionModeChoice | undefined
  agent: string | undefined
}

export type NewSessionCreateBody = Partial<Record<SessionFeatureName, boolean>> & {
  permissionMode?: PermissionMode
  strict?: StrictChoice
  type?: Exclude<SessionModeChoice, "interactive">
  agent?: string
}

export function newSessionCreateBody(draft: NewSessionDraft): NewSessionCreateBody {
  const features: Partial<Record<SessionFeatureName, boolean>> = {}
  for (const name of DRAFT_FEATURE_NAMES) {
    const stance = draft.features?.[name]
    if (stance !== undefined) features[name] = stance
  }
  return {
    ...(draft.agent !== undefined ? { agent: draft.agent } : {}),
    ...(draft.permissionMode !== "ask" ? { permissionMode: draft.permissionMode } : {}),
    ...(draft.strict !== undefined ? { strict: draft.strict } : {}),
    ...features,
    ...(draft.mode !== undefined && draft.mode !== "interactive" ? { type: draft.mode } : {}),
  }
}

export type FollowupDraft = {
  sessionID: string
  sessionDirectory: string
  prompt: Prompt
  context: (ContextItem & { key: string })[]
  agent: string
  model?: { providerID: string; modelID: string }
  override?: { providerID: string; modelID: string }
  variant?: string
}

type FollowupSendInput = {
  client: DirectorySDK["client"]
  serverSync: ServerSync
  sync: DirectorySync
  draft: FollowupDraft
  messageID?: string
  optimisticBusy?: boolean
  before?: () => Promise<boolean> | boolean
}

const draftText = (prompt: Prompt) => prompt.map((part) => ("content" in part ? part.content : "")).join("")

const draftImages = (prompt: Prompt) => prompt.filter((part): part is ImageAttachmentPart => part.type === "image")

export async function sendFollowupDraft(input: FollowupSendInput): Promise<string | undefined> {
  const text = draftText(input.draft.prompt)
  const images = draftImages(input.draft.prompt)
  const setBusy = () => {
    if (!input.optimisticBusy) return
    input.serverSync.session.set("session_status", input.draft.sessionID, { type: "busy" })
  }

  const setIdle = () => {
    if (!input.optimisticBusy) return
    input.serverSync.session.set("session_status", input.draft.sessionID, { type: "idle" })
  }

  const wait = async () => {
    const ok = await input.before?.()
    if (ok === false) return false
    return true
  }


  const messageID = input.messageID ?? Identifier.ascending("message")
  const prompt = buildPrompt({
    prompt: input.draft.prompt,
    context: input.draft.context,
    images,
    text,
    sessionDirectory: input.draft.sessionDirectory,
  })

  setBusy()

  const showOptimistic = () => {
    try {
      input.serverSync.nativeMessages?.optimistic(input.draft.sessionID, {
        id: messageID,
        type: "user",
        text,
        time: { created: Date.now() },
        metadata: { [OPTIMISTIC_METADATA_KEY]: true },
      })
    } catch {
      /* a transcript that cannot render the echo must still deliver the prompt */
    }
  }
  const forgetOptimistic = () => {
    try {
      input.serverSync.nativeMessages?.forget(input.draft.sessionID, messageID)
    } catch {
      /* nothing to take back */
    }
  }
  showOptimistic()

  try {
    if (!(await wait())) {
      setIdle()
      forgetOptimistic()
      return undefined
    }

    const record = input.serverSync.session.get(input.draft.sessionID)
    const picked = input.draft.override
    if (picked) {
      if (
        record?.model?.providerID !== picked.providerID ||
        record?.model?.id !== picked.modelID ||
        (input.draft.variant !== undefined && record?.model?.variant !== input.draft.variant)
      )
        await input.client.v2.session.switchModel({
          sessionID: input.draft.sessionID,
          model: {
            providerID: picked.providerID,
            id: picked.modelID,
            ...(input.draft.variant ? { variant: input.draft.variant } : {}),
          },
        })
    } else if (record?.model) {
      await input.client.v2.session.switchModel({ sessionID: input.draft.sessionID, model: null })
    }
    if (record?.agent === undefined && input.draft.agent !== undefined)
      await input.client.v2.session.switchAgent({ sessionID: input.draft.sessionID, agent: input.draft.agent })
    const admitted = await input.client.v2.session.prompt({
      sessionID: input.draft.sessionID,
      id: messageID,
      prompt,
    })
    kickPendingPrompts()
    const landed = admitted.data?.data?.sessionID
    if (landed !== undefined && landed !== input.draft.sessionID) forgetOptimistic()
    return landed ?? input.draft.sessionID
  } catch (err) {
    setIdle()
    forgetOptimistic()
    throw err
  }
}

type PromptSubmitInput = {
  prompt: ReturnType<typeof usePrompt>
  info: Accessor<{ id: string; location?: { directory: string } } | undefined>
  imageAttachments: Accessor<ImageAttachmentPart[]>
  commentCount: Accessor<number>
  mode: Accessor<"normal" | "shell">
  working: Accessor<boolean>
  editor: () => HTMLDivElement | undefined
  queueScroll: () => void
  promptLength: (prompt: Prompt) => number
  addToHistory: (prompt: Prompt, mode: "normal" | "shell") => void
  resetHistoryNavigation: () => void
  setMode: (mode: "normal" | "shell") => void
  newSessionWorktree?: Accessor<string | undefined>
  onNewSessionWorktreeReset?: () => void
  stopSession?: () => Promise<void>
  onSubmit?: () => void
  sessionID?: Accessor<string | undefined>
}

export function createPromptSubmit(input: PromptSubmitInput) {
  const navigate = useNavigate()
  const sdk = useSDK()
  const sync = useSync()
  const serverSync = useServerSync()
  const local = useLocal()
  const prompt = input.prompt
  const layout = useLayout()
  const language = useLanguage()
  const sessionID = input.sessionID ?? (() => undefined)
  const [search] = useSearchParams<{ draftId?: string }>()
  const tabs = useTabs()
  const server = useServer()
  const pendingKey = (sessionID: string) => ScopedKey.from(sdk().scope, sessionID)

  const errorMessage = (err: unknown) => layoutErrorMessage(err, language.t("common.requestFailed"))

  const abort = async () => {
    const id = sessionID()
    if (!id) return Promise.resolve()

    serverSync().session.set("todo", id, [])

    const key = pendingKey(id)
    const queued = pending.get(key)
    if (queued) {
      queued.abort.abort()
      queued.cleanup()
      pending.delete(key)
      return Promise.resolve()
    }
    return (
      input.stopSession
        ? input.stopSession()
        : sdk()
            .client.v2.session.interrupt({ sessionID: id })
            .then(() => undefined)
    ).catch((err) => {
      showToast({
        title: language.t("common.requestFailed"),
        description: errorMessage(err),
      })
    })
  }

  const restoreCommentItems = (
    target: ReturnType<ReturnType<typeof usePrompt>["capture"]>,
    items: (ContextItem & { key: string })[],
  ) => {
    for (const item of items) {
      target.context.add({
        type: "file",
        path: item.path,
        selection: item.selection,
        comment: item.comment,
        commentID: item.commentID,
        commentOrigin: item.commentOrigin,
        preview: item.preview,
      })
    }
  }

  const clearContext = (target: ReturnType<ReturnType<typeof usePrompt>["capture"]>) => {
    for (const item of target.context.items()) {
      target.context.remove(item.key)
    }
  }

  const seed = (dir: string, info: Session) => {
    serverSync().session.remember(info)
    const [, setStore] = serverSync().child(dir)
    setStore("session", (list: Session[]) => {
      const result = Binary.search(list, info.id, (item) => item.id)
      const next = [...list]
      if (result.found) {
        next[result.index] = info
        return next
      }
      next.splice(result.index, 0, info)
      return next
    })
  }

  const handleSubmit = async (event: Event) => {
    event.preventDefault()

    const target = prompt.capture()
    const submission = createPromptSubmissionState({
      target,
      prompt: target.current(),
      context: target.context.items().slice(),
    })
    const currentPrompt = submission.prompt
    const context = submission.context
    const text = currentPrompt.map((part) => ("content" in part ? part.content : "")).join("")
    const images = input.imageAttachments().slice()
    const mode = input.mode()

    if (text.trim().length === 0 && images.length === 0 && input.commentCount() === 0) {
      if (input.working()) {
        pushStopLedger({
          sessionID: sessionID(),
          shown: "stop",
          working: true,
          blank: true,
          resuming: false,
          action: "submit-abort",
        })
        void abort()
      }
      return
    }
    if (input.working())
      pushStopLedger({
        sessionID: sessionID(),
        shown: "stop",
        working: true,
        blank: false,
        resuming: false,
        action: "submit-send",
      })

    const currentModel = local.model.current()
    const currentOverride = local.model.override()
    const currentAgent = local.agent.current()
    const variant = local.model.variant.current()
    const human =
      currentAgent?.name === "owner" ||
      (currentAgent !== undefined && sync().data.config?.agents?.[currentAgent.name]?.kind === "human")
    if ((!human && !currentModel) || !currentAgent) {
      showToast({
        title: language.t("prompt.toast.modelAgentRequired.title"),
        description: language.t("prompt.toast.modelAgentRequired.description"),
      })
      return
    }

    input.addToHistory(currentPrompt, mode)
    input.resetHistoryNavigation()

    const projectDirectory = sdk().directory
    const isNewSession = !sessionID()
    const worktreeSelection = input.newSessionWorktree?.() || "main"

    let sessionDirectory = projectDirectory
    let client = sdk().client

    if (isNewSession) {
      if (worktreeSelection === "create") {
        const createdWorktree = await client.worktree
          .create({ directory: projectDirectory })
          .then((x) => x.data)
          .catch((err) => {
            showToast({
              title: language.t("prompt.toast.worktreeCreateFailed.title"),
              description: errorMessage(err),
            })
            return undefined
          })

        if (!createdWorktree?.directory) {
          showToast({
            title: language.t("prompt.toast.worktreeCreateFailed.title"),
            description: language.t("common.requestFailed"),
          })
          return
        }
        WorktreeState.pending(sdk().scope, createdWorktree.directory)
        sessionDirectory = createdWorktree.directory
      }

      if (worktreeSelection !== "main" && worktreeSelection !== "create") {
        sessionDirectory = worktreeSelection
      }

      if (!sameDirectory(sessionDirectory, projectDirectory)) {
        client = sdk().createClient({
          directory: sessionDirectory,
          throwOnError: true,
        })
        serverSync().child(sessionDirectory)
      }

      input.onNewSessionWorktreeReset?.()
    }

    let session = input.info()
    if (!session && isNewSession) {
      const created = await client.v2.session
        .create(
          newSessionCreateBody({
            permissionMode: local.permissionMode.current(),
            strict: local.strict.current(),
            features: local.features.current(),
            mode: local.mode.current(),
            agent: currentAgent.name,
          }),
        )
        .then((x) => x.data?.data ?? undefined)
        .catch((err) => {
          showToast({
            title: language.t("prompt.toast.sessionCreateFailed.title"),
            description: errorMessage(err),
          })
          return undefined
        })
      if (created) {
        seed(sessionDirectory, created)
        session = created
        local.session.promote(sessionDirectory, session.id)
        layout.handoff.setTabs(base64Encode(sessionDirectory), session.id)
        const draftID = search.draftId
        if (draftID)
          tabs.promoteDraft(draftID, {
            server: tabs.draft(draftID).server,
            sessionId: session.id,
            agent: created.agent,
          })
        else navigate(`/${base64Encode(sessionDirectory)}/session/${session.id}`)
        submission.retarget(prompt.capture({ dir: base64Encode(sessionDirectory), id: session.id }))
      }
    }
    if (!session) {
      showToast({
        title: language.t("prompt.toast.promptSendFailed.title"),
        description: language.t("prompt.toast.promptSendFailed.description"),
      })
      return
    }

    if (!isNewSession && session.location && !sameDirectory(session.location.directory, projectDirectory)) {
      sessionDirectory = session.location.directory
      client = sdk().createClient({
        directory: sessionDirectory,
        throwOnError: true,
      })
      serverSync().child(sessionDirectory)
    }

    const model = currentModel
      ? {
          modelID: currentModel.id,
          providerID: currentModel.provider.id,
        }
      : undefined
    const agent = currentAgent.name
    const draft: FollowupDraft = {
      sessionID: session.id,
      sessionDirectory,
      prompt: currentPrompt,
      context,
      agent,
      model,
      override:
        !human && currentOverride
          ? { providerID: currentOverride.providerID, modelID: currentOverride.modelID }
          : undefined,
      variant,
    }

    const clearInput = () => {
      submission.clear()
      input.setMode("normal")
    }

    const restoreInput = () => {
      const restored = submission.restore()
      if (!restored) return false
      restored.target.set(restored.prompt, input.promptLength(restored.prompt))
      if (!submission.current(prompt.capture())) return true
      input.setMode(mode)
      requestAnimationFrame(() => {
        const editor = input.editor()
        if (!editor) return
        editor.focus()
        setCursorPosition(editor, input.promptLength(currentPrompt))
        input.queueScroll()
      })
      return true
    }

    input.onSubmit?.()

    if (mode === "shell") {
      if (images.length > 0) {
        showToast({
          title: language.t("prompt.toast.attachmentsUnsupportedHere.title"),
          description: language.t("prompt.toast.attachmentsUnsupportedHere.description"),
        })
        return
      }
      clearInput()
      client.v2.session
        .shell({
          sessionID: session.id,
          command: text,
        })
        .catch((err) => {
          showToast({
            title: language.t("prompt.toast.shellSendFailed.title"),
            description: errorMessage(err),
          })
          restoreInput()
        })
      return
    }

    const commentItems = context.filter((item) => item.type === "file" && !!item.comment?.trim())
    const messageID = Identifier.ascending("message")

    for (const item of commentItems) submission.target().context.remove(item.key)
    clearInput()

    const waitForWorktree = async () => {
      const worktree = WorktreeState.get(sdk().scope, sessionDirectory)
      if (!worktree || worktree.status !== "pending") return true

      if (sameDirectory(sessionDirectory, projectDirectory)) {
        sync().set("session_status", session.id, { type: "busy" })
      }

      const controller = new AbortController()
      const cleanup = () => {
        if (sameDirectory(sessionDirectory, projectDirectory)) {
          sync().set("session_status", session.id, { type: "idle" })
        }
        if (restoreInput()) restoreCommentItems(submission.target(), commentItems)
      }

      pending.set(pendingKey(session.id), { abort: controller, cleanup })

      const abortWait = new Promise<Awaited<ReturnType<typeof WorktreeState.wait>>>((resolve) => {
        if (controller.signal.aborted) {
          resolve({ status: "failed", message: "aborted" })
          return
        }
        controller.signal.addEventListener(
          "abort",
          () => {
            resolve({ status: "failed", message: "aborted" })
          },
          { once: true },
        )
      })

      const timeoutMs = 5 * 60 * 1000
      const timer = { id: undefined as number | undefined }
      const timeout = new Promise<Awaited<ReturnType<typeof WorktreeState.wait>>>((resolve) => {
        timer.id = window.setTimeout(() => {
          resolve({
            status: "failed",
            message: language.t("workspace.error.stillPreparing"),
          })
        }, timeoutMs)
      })

      const result = await Promise.race([
        WorktreeState.wait(sdk().scope, sessionDirectory),
        abortWait,
        timeout,
      ]).finally(() => {
        if (timer.id === undefined) return
        clearTimeout(timer.id)
      })
      pending.delete(pendingKey(session.id))
      if (controller.signal.aborted) return false
      if (result.status === "failed") throw new Error(result.message)
      return true
    }

    void sendFollowupDraft({
      client,
      sync: sync(),
      serverSync: serverSync(),
      draft,
      messageID,
      optimisticBusy: !human && sameDirectory(sessionDirectory, projectDirectory),
      before: waitForWorktree,
    })
      /**
       * 🔴 **A PROMPT THAT LANDED SOMEWHERE ELSE TAKES THE VIEW WITH IT.**
       *
       * The kernel resolves a filed chat to the colleague's CURRENT chat and says which session took
       * the prompt (`Admitted.sessionID`). That answer exists so this can happen: without it the user's
       * message would be delivered into a chat they are not looking at, and their screen would sit on
       * the superseded conversation showing an optimistic echo that never arrives.
       *
       * ⚠️ This is the COURTESY, not the correctness. The kernel resolves the address whether or not
       * any client listens, which is the point of doing it there — the CLI, a colleague's `ask` and
       * every integration get the same delivery without implementing anything.
       *
       * Navigating is enough to move the tab: the route effect in `app.tsx` calls `addSessionTab`,
       * which re-points the colleague's standing tab at the id it is given rather than opening a
       * second one.
       */
      .then((landed) => {
        if (landed === undefined || landed === draft.sessionID) return
        navigate(`/${base64Encode(sessionDirectory)}/session/${landed}`)
      })
      .catch((err) => {
        pending.delete(pendingKey(session.id))
        if (sameDirectory(sessionDirectory, projectDirectory)) {
          sync().set("session_status", session.id, { type: "idle" })
        }
        if (isSessionNotFoundError(err, draft.sessionID)) {
          forgetGoneSession({ session: serverSync().session, tabs, server: server.key, sessionID: draft.sessionID })
          if (restoreInput()) restoreCommentItems(submission.target(), commentItems)
          return
        }
        showToast({
          title: language.t("prompt.toast.promptSendFailed.title"),
          description: errorMessage(err),
        })
        if (restoreInput()) restoreCommentItems(submission.target(), commentItems)
      })
  }

  return {
    abort,
    handleSubmit,
  }
}
