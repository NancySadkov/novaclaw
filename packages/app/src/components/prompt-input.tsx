import { useSpring } from "@novaclaw/ui/motion-spring"
import {
  createEffect,
  on,
  Component,
  Show,
  onCleanup,
  onMount,
  createMemo,
  createSignal,
  type JSX,
} from "solid-js"
import { createStore } from "solid-js/store"
import type { useLocal } from "@/context/local"
import { useFile } from "@/context/file"
import { ContentPart, DEFAULT_PROMPT, isPromptEqual, Prompt, usePrompt, ImageAttachmentPart } from "@/context/prompt"
import { useLayout } from "@/context/layout"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useComments } from "@/context/comments"
import { DockShellForm } from "@novaclaw/ui/dock-surface"
import { Icon } from "@novaclaw/ui/v2/icon"
import { KeybindV2 } from "@novaclaw/ui/v2/keybind-v2"
import { TooltipV2 } from "@novaclaw/ui/v2/tooltip-v2"
import { Icon as IconV2 } from "@novaclaw/ui/v2/icon"
import { observeAncestorReattachment } from "@/utils/dom-reattachment"
import { createSettledResource } from "@/utils/settled-resource"
import { IconButtonV2 } from "@novaclaw/ui/v2/icon-button-v2"
import { Spinner } from "@novaclaw/ui/spinner"
import { pushStopLedger } from "./prompt-input/stop-ledger"
import { submitButtonOf } from "./prompt-input/submit-button"
import { useDialog } from "@novaclaw/ui/context/dialog"
import { SessionContextUsage } from "@/components/session-context-usage"
import { TeamChatButton } from "@/components/team-chat-button"
import { SessionActivityIndicators } from "@/components/session/session-activity-indicators"
import { useCommand } from "@/context/command"
import { useLanguage } from "@/context/language"
import { useExpertise } from "@/context/expertise"
import {
  ComposerAttachmentsTray,
  ComposerControlsRow,
  ComposerEditorSurface,
  ComposerVariantControl,
  type ComposerAttachmentsTrayState,
  type ComposerFeaturesControlState,
  type ComposerAgentControlState,
  type ComposerAgentOption,
  type ComposerRemoteChatState,
} from "@/components/composer"
import { usePlatform } from "@/context/platform"
import { getCursorPosition } from "./prompt-input/editor-dom"
import { createEditorCore } from "./prompt-input/editor-core"
import { createPromptAttachments } from "./prompt-input/attachments"
import { ACCEPTED_FILE_TYPES, pickAttachmentFiles } from "./prompt-input/files"
import { createPersistedPromptInputHistory, type PromptInputHistory, promptLength } from "./prompt-input/history"
import { createPromptInputHistoryController } from "./prompt-input/history-controller"
import { createPromptInputKeyboardController } from "./prompt-input/keyboard-controller"
import { createPromptSubmit, type FollowupDraft } from "./prompt-input/submit"
import { composerMounts } from "./prompt-input/mount-registry"
import { createPromptInputTransientState } from "./prompt-input/transient-state"
import { showToast } from "@/utils/toast"
import { ComposerVoiceInput } from "./composer/voice-input"
import { useServer } from "@/context/server"
import { useGlobal } from "@/context/global"
import type { Touch } from "@novaclaw/core/visceral/touch"
import { ComposerEmojiPicker, ComposerTouchPalette, TouchBubbles, createTouchBubbles } from "./composer/visceral-controls"
import { useServerSync } from "@/context/server-sync"
import { TouchEditor, type TouchDraft, type TouchKind } from "./composer/touch-editor"
import { InstanceFetchError } from "@/utils/instance-fetch"
import { instanceFetch } from "@/utils/instance-fetch"
import { useServerSDK } from "@/context/server-sdk"
import { reconnectingPromptAttempt } from "./prompt-input/connection-state"
import { PromptConnectionBoundary } from "./prompt-input/connection-notice"

export type PromptInputState = ReturnType<typeof usePrompt>

export { createPromptInputHistory } from "./prompt-input/history"
export type { PromptInputHistory }

export type PromptInputSubmission = {
  abort: () => Promise<void> | void
  handleSubmit: (event: Event) => Promise<void> | void
}

export type PromptInputControls = {
  agents: {
    current: string | undefined
  }
  model: {
    selection: ReturnType<typeof useLocal>["model"]
    loading: boolean
  }
  agent: {
    visible: boolean
    option: ComposerAgentOption | undefined
  }
  features: Pick<ComposerFeaturesControlState, "current" | "override" | "origin" | "set" | "inherit">

  mode: {
    current: "interactive" | "goal-oriented"
    set: (value: "interactive" | "goal-oriented") => void
  }
  remote: ComposerRemoteChatState
  session: {
    id?: string
    reviewPanel: {
      opened: () => boolean
      openChanges: () => void
      openFile: (path: string) => void
    }
  }
}

export interface PromptInputProps {
  class?: string
  variant?: "dock" | "new-session"
  state?: PromptInputState
  history?: PromptInputHistory
  submission?: PromptInputSubmission
  controls: PromptInputControls
  ref?: (el: HTMLDivElement) => void
  newSessionWorktree?: string
  onNewSessionWorktreeReset?: () => void
  edit?: { id: string; prompt: Prompt; context: FollowupDraft["context"] }
  onEditLoaded?: () => void
  stop?: { working: () => boolean; pending: () => boolean; stopping: () => boolean; run: () => Promise<void> }
  onSubmit?: () => void
  toolbar?: JSX.Element
  resume?: { available: () => boolean; run: () => Promise<void> | void }
}

export const PromptInput: Component<PromptInputProps> = (props) => {
  const sdk = useSDK()
  const serverSDK = useServerSDK()
  const touchServer = useServer()
  const touchSync = useServerSync()
  const touchGlobal = useGlobal()

  const sync = useSync()
  const files = useFile()
  const prompt = props.state ?? usePrompt()
  const layout = useLayout()
  const comments = useComments()
  const dialog = useDialog()
  const command = useCommand()
  const language = useLanguage()
  const platform = usePlatform()
  const expertise = useExpertise()
  let editorRef!: HTMLDivElement
  let fileInputRef: HTMLInputElement | undefined
  let scrollRef!: HTMLDivElement

  const mirror = { input: false }
  const inset = 56

  const editor = createEditorCore({ editor: () => editorRef, empty: () => DEFAULT_PROMPT })
  onMount(() => {
    const stop = observeAncestorReattachment(editorRef, () => editor.restoreCursor(prompt.cursor()))
    onCleanup(stop)
  })

  const scrollCursorIntoView = () =>
    editor.scrollCursorIntoView(scrollRef, {
      inset,
      contentLength: promptLength(prompt.current().filter((part) => part.type !== "image")),
    })

  const queueScroll = (count = 2) => {
    requestAnimationFrame(() => {
      scrollCursorIntoView()
      if (count > 1) queueScroll(count - 1)
    })
  }

  const commentInReview = (path: string) => {
    const sessionID = props.controls.session.id
    if (!sessionID) return false

    const diffs = sync().data.session_diff[sessionID]
    if (!diffs) return false
    return diffs.some((diff) => diff.file === path)
  }

  const openComment = (item: { path: string; commentID?: string; commentOrigin?: "review" | "file" }) => {
    if (!item.commentID) return

    const focus = { file: item.path, id: item.commentID }
    comments.setActive(focus)

    const queueCommentFocus = (attempts = 6) => {
      const schedule = (left: number) => {
        requestAnimationFrame(() => {
          comments.setFocus({ ...focus })
          if (left <= 0) return
          requestAnimationFrame(() => {
            const current = comments.focus()
            if (!current) return
            if (current.file !== focus.file || current.id !== focus.id) return
            schedule(left - 1)
          })
        })
      }

      schedule(attempts)
    }

    const wantsReview = item.commentOrigin === "review" || (item.commentOrigin !== "file" && commentInReview(item.path))
    if (wantsReview) {
      props.controls.session.reviewPanel.openChanges()
      queueCommentFocus()
      return
    }

    props.controls.session.reviewPanel.openFile(item.path)
    void Promise.resolve(files.load(item.path)).finally(() => queueCommentFocus())
  }

  const info = createMemo(() => (props.controls.session.id ? sync().session.get(props.controls.session.id) : undefined))
  const working = createMemo(() => {
    if (props.stop) return props.stop.working()
    const id = props.controls.session.id
    return id ? sync().data.session_working(id) : false
  })
  const imageAttachments = createMemo(() =>
    prompt.current().filter((part): part is ImageAttachmentPart => part.type === "image"),
  )

  const [store, setStore] = createPromptInputTransientState(() => prompt.capture())
  const buttonsSpring = useSpring(() => (store.mode === "normal" ? 1 : 0), { visualDuration: 0.2, bounce: 0 })
  const motion = (value: number) => ({
    opacity: value,
    transform: `scale(${0.98 + value * 0.02})`,
    filter: `blur(${(1 - value) * 2}px)`,
    "pointer-events": value > 0.5 ? ("auto" as const) : ("none" as const),
  })
  const buttons = createMemo(() => motion(buttonsSpring()))
  const shell = createMemo(() => motion(1 - buttonsSpring()))
  const control = createMemo(() => ({ height: "28px", ...buttons() }))

  const commentCount = createMemo(() => {
    if (store.mode === "shell") return 0
    return prompt.context.items().filter((item) => !!item.comment?.trim()).length
  })
  const blank = createMemo(() => {
    const text = prompt
      .current()
      .map((part) => ("content" in part ? part.content : ""))
      .join("")
    return text.trim().length === 0 && imageAttachments().length === 0 && commentCount() === 0
  })
  const stopFlight = createMemo(() => (props.stop?.pending() ?? false) || (props.stop?.stopping() ?? false))
  const resuming = createMemo(() => !working() && blank() && !!props.resume?.available())
  const shownButton = createMemo(() =>
    submitButtonOf({ working: working(), blank: blank(), resuming: resuming(), stopFlight: stopFlight() }),
  )
  const stopping = createMemo(() => shownButton() === "stop")
  const tip = () => {
    if (stopping() || stopFlight()) {
      return (
        <div class="flex items-center gap-2">
          <span>{language.t("prompt.action.stop")}</span>
          <span class="text-icon-base text-12-medium text-[10px]!">{language.t("common.key.esc")}</span>
        </div>
      )
    }

    if (resuming()) return <span>{language.t("prompt.action.resume")}</span>

    return (
      <div class="flex items-center gap-2">
        <span>{language.t(working() ? "prompt.action.sendWhileWorking" : "prompt.action.send")}</span>
        <Icon name="enter" size="normal" class="text-icon-base" />
      </div>
    )
  }

  const contextItems = createMemo(() => {
    const items = prompt.context.items()
    if (store.mode !== "shell") return items
    return items.filter((item) => !item.comment?.trim())
  })

  const history = props.history ?? createPersistedPromptInputHistory()

  const placeholder = createMemo(() =>
    store.mode === "shell"
      ? language.t("prompt.placeholder.shell", { example: "git status" })
      : language.t("prompt.placeholder.simple"),
  )

  const historyController = createPromptInputHistoryController({
    history,
    comments,
    prompt,
    editor,
    store,
    setStore,
    queueScroll,
  })
  const getCaretState = () => editor.caretState(promptLength(prompt.current()))

  const escBlur = () => platform.platform === "desktop" && platform.os === "macos"

  const pick = () => {
    pickAttachmentFiles({
      picker: platform.openAttachmentPickerDialog,
      directory: () => sdk().directory,
      fallback: () => fileInputRef?.click(),
      onFile: addAttachment,
      onError: (error) =>
        showToast({
          variant: "error",
          title: language.t("common.requestFailed"),
          description: error instanceof Error ? error.message : String(error),
        }),
    })
  }

  const setMode = (mode: "normal" | "shell") => {
    setStore("mode", mode)
    requestAnimationFrame(() => editorRef?.focus())
  }

  const shellModeKey = "mod+shift+x"
  const normalModeKey = "mod+shift+e"

  command.register("prompt-input", () => [
    {
      id: "file.attach",
      title: language.t("prompt.action.attachFile"),
      category: language.t("command.category.file"),
      keybind: "mod+u",
      disabled: store.mode !== "normal",
      onSelect: pick,
    },
    {
      id: "prompt.mode.shell",
      title: language.t("command.prompt.mode.shell"),
      category: language.t("command.category.session"),
      keybind: shellModeKey,
      disabled: store.mode === "shell" || !expertise.atLeast("advanced"),
      onSelect: () => setMode("shell"),
    },
    {
      id: "prompt.mode.normal",
      title: language.t("command.prompt.mode.normal"),
      category: language.t("command.category.session"),
      keybind: normalModeKey,
      disabled: store.mode === "normal",
      onSelect: () => setMode("normal"),
    },
  ])

  const resetHistoryNavigation = historyController.reset

  const restoreFocus = () => {
    requestAnimationFrame(() => {
      const cursor = prompt.cursor() ?? promptLength(prompt.current())
      editor.focusAt(cursor)
      queueScroll()
    })
  }

  const [composing, setComposing] = createSignal(false)
  const isImeComposing = (event: KeyboardEvent) => event.isComposing || composing() || event.keyCode === 229

  const handleBlur = () => {
    setComposing(false)
  }

  const handleCompositionStart = () => {
    setComposing(true)
  }

  const handleCompositionEnd = () => {
    setComposing(false)
    requestAnimationFrame(() => {
      if (composing()) return
      reconcile(prompt.current().filter((part) => part.type !== "image"))
    })
  }

  const reconcile = (input: Prompt) => {
    if (mirror.input) {
      mirror.input = false
      if (editor.isNormalized()) return

      editor.renderWithCursor(input, prompt.cursor())
      return
    }

    const dom = editor.parse()
    if (editor.isNormalized() && isPromptEqual(input, dom)) return

    editor.renderWithCursor(input, prompt.cursor())
  }

  createEffect(
    on(
      () => prompt.current(),
      (parts) => {
        if (composing()) return
        reconcile(parts.filter((part) => part.type !== "image"))
      },
    ),
  )

  const handleInput = () => {
    const rawParts = editor.parse()
    const images = imageAttachments()
    const cursorPosition = getCursorPosition(editorRef)
    const rawText =
      rawParts.length === 1 && rawParts[0]?.type === "text"
        ? rawParts[0].content
        : rawParts.map((p) => ("content" in p ? p.content : "")).join("")
    const hasNonText = rawParts.some((part) => part.type !== "text")
    const textContent = (editorRef.textContent ?? "").replace(/\u200B/g, "")
    const shouldReset =
      textContent.length === 0 && rawText.replace(/\n/g, "").length === 0 && !hasNonText && images.length === 0

    if (shouldReset) {
      resetHistoryNavigation()
      if (prompt.dirty()) {
        mirror.input = true
        prompt.set(DEFAULT_PROMPT, 0)
      }
      queueScroll()
      return
    }

    resetHistoryNavigation()

    mirror.input = true
    prompt.set([...rawParts, ...images], cursorPosition)
    queueScroll()
  }

  const addPart = (part: ContentPart) => {
    const inserted = editor.insertPart(part, {
      fallbackCursor: () => prompt.cursor() ?? promptLength(prompt.current()),
    })
    if (!inserted) return false

    handleInput()
    return true
  }

  const addToHistory = historyController.add

  createEffect(
    on(
      () => props.edit?.id,
      (id) => {
        const edit = props.edit
        if (!id || !edit) return

        for (const item of prompt.context.items()) {
          prompt.context.remove(item.key)
        }

        for (const item of edit.context) {
          prompt.context.add({
            type: item.type,
            path: item.path,
            selection: item.selection,
            comment: item.comment,
            commentID: item.commentID,
            commentOrigin: item.commentOrigin,
            preview: item.preview,
          })
        }

        setStore("mode", "normal")
        setStore("historyIndex", -1)
        setStore("savedPrompt", null)
        prompt.set(edit.prompt, promptLength(edit.prompt))
        requestAnimationFrame(() => {
          editor.focusAt(promptLength(edit.prompt))
          queueScroll()
        })
        props.onEditLoaded?.()
      },
      { defer: true },
    ),
  )

  const navigateHistory = historyController.navigate

  const { addAttachment, addAttachments, removeAttachment, handlePaste } = createPromptAttachments({
    prompt,
    editor: () => editorRef,
    isDialogActive: () => !!dialog.active,
    setDraggingType: (type) => setStore("draggingType", type),
    focusEditor: () => editor.focusAt(promptLength(prompt.current())),
    addPart,
    readClipboardImage: platform.readClipboardImage,
    getPathForFile: platform.getPathForFile,
  })

  const fileAttachmentInput = () => (
    <input
      ref={(el) => (fileInputRef = el)}
      type="file"
      multiple
      accept={ACCEPTED_FILE_TYPES.join(",")}
      class="hidden"
      onChange={(e) => {
        const list = e.currentTarget.files
        if (list) void addAttachments(Array.from(list))
        e.currentTarget.value = ""
      }}
    />
  )

  const variants = createMemo(() => ["default", ...props.controls.model.selection.variant.list()])
  const showVariantControl = createMemo(() => props.controls.model.selection.variant.list().length > 0)
  const { abort, handleSubmit } =
    props.submission ??
    createPromptSubmit({
      prompt,
      info,
      imageAttachments,
      commentCount,
      mode: () => store.mode,
      working,
      editor: () => editorRef,
      queueScroll,
      promptLength,
      addToHistory,
      resetHistoryNavigation: () => {
        resetHistoryNavigation(true)
      },
      setMode: (mode) => setStore("mode", mode),
      newSessionWorktree: () => props.newSessionWorktree,
      onNewSessionWorktreeReset: props.onNewSessionWorktreeReset,
      stopSession: props.stop?.run,
      onSubmit: props.onSubmit,
      sessionID: () => props.controls.session.id,
    })

  const submit = (event: Event) => {
    if (!resuming()) return handleSubmit(event)
    event.preventDefault()
    void props.resume?.run()
  }

  const promptText = () =>
    prompt
      .current()
      .map((part) => ("content" in part ? part.content : ""))
      .join("")

  const handleKeyDown = createPromptInputKeyboardController({
    state: {
      mode: () => store.mode,
      historyIndex: () => store.historyIndex,
    },
    editor: {
      element: () => editorRef,
      collapseBackspaceAtZeroWidth: editor.collapseBackspaceAtZeroWidth,
      blur: () => editorRef.blur(),
      caret: getCaretState,
    },
    advanced: () => expertise.atLeast("advanced"),
    composing: isImeComposing,
    working,
    promptText,
    attachmentCount: () => imageAttachments().length,
    commentCount,
    setMode: (mode) => setStore("mode", mode),
    pickAttachment: pick,
    abort,
    blurOnEscape: escBlur,
    addNewline: () => addPart({ type: "text", content: "\n", start: 0, end: 0 }),
    navigateHistory,
    submit,
  })

  const providersLoading = () => props.controls.model.loading
  const providersShouldFadeIn = createMemo<boolean>((prev) => prev ?? providersLoading())

  const [promptLoadSucceeded] = createSettledResource(
    () => prompt.ready.promise,
    async (promise) => (await promise) === true,
  )

  createEffect(() => {
    const release = composerMounts.register(props.controls.session.id ?? "draft")
    onCleanup(release)
  })

  let autoFocused = false
  createEffect(() => {
    if (autoFocused || !prompt.ready()) return
    autoFocused = true
    const active = document.activeElement
    const idle = !active || active === document.body || !(active instanceof HTMLElement) || active.tagName === "BUTTON"
    if (!idle) return
    if (editorRef?.isConnected) editor.placeCursorAtEnd()
  })

  const designPlaceholder = () => placeholder()

  const newSession = () => props.variant === "new-session"
  const featuresControlState = createMemo<ComposerFeaturesControlState>(() => ({
    current: props.controls.features.current,
    override: props.controls.features.override,
    origin: props.controls.features.origin,
    mode: props.controls.mode.current,
    agent: props.controls.agents.current,
    remote: props.controls.remote,
    style: control(),
    set: (feature, enabled) => props.controls.features.set(feature, enabled),
    inherit: (feature) => props.controls.features.inherit(feature),
    setMode: (value) => props.controls.mode.set(value),
    onClose: restoreFocus,
  }))
  const agentControlState = createMemo<ComposerAgentControlState>(() => {
    const option = props.controls.agent.option
    return {
      options: option ? [option] : [],
      selectedID: option?.id,
      working: false,
      readOnly: true,
      onSelect: () => {},
    }
  })
  const reconnectingAttempt = createMemo(() => {
    const connection = serverSDK()
    return reconnectingPromptAttempt(connection.streamStatus(), connection.reconnectAttempt())
  })
  const attachmentsTrayState = createMemo<ComposerAttachmentsTrayState>(() => ({
    dragging: store.draggingType,
    contextItems: contextItems(),
    isContextItemActive: (item) => {
      const active = comments.active()
      return !!item.commentID && item.commentID === active?.id && item.path === active?.file
    },
    openComment,
    removeContextItem: (item) => {
      if (item.commentID) comments.remove(item.path, item.commentID)
      prompt.context.remove(item.key)
    },
    images: imageAttachments(),
    removeImage: removeAttachment,
  }))
  const touchOfficer = createMemo(() => {
    const session = info()
    const current = touchServer.current
    if (!session?.agent || !current) return undefined
    const officer = touchGlobal.ensureServerCtx(current).agents.list().find((agent) => agent.id === session.agent)
    const config = officer?.config as Record<string, unknown> | undefined
    return config?.["touchDelivery"] === true && config["visceralMode"] === true ? officer : undefined
  })
  const instanceCall = <T,>(route: string, method: string, body?: unknown) => {
    const http = serverSDK().server.http
    if (!http) return Promise.resolve(undefined)
    return instanceFetch<T>(http, {
      route,
      method,
      directory: sdk().directory,
      directoryVia: "header",
      timeoutMs: 15_000,
      ...(body === undefined ? {} : { body }),
    })
  }
  const [touchKinds, setTouchKinds] = createSignal<readonly TouchKind[]>()
  const loadTouchKinds = () =>
    void instanceCall<{ kinds: readonly TouchKind[] }>("api/touch", "GET")
      .then((answer) => answer && setTouchKinds(answer.kinds))
      .catch(() => undefined)
  createEffect(on(touchOfficer, (officer) => officer && loadTouchKinds()))
  const saveTouch = (draft: TouchDraft) => {
    const { id, action, ...kind } = draft
    return instanceCall<TouchKind>(`api/touch/${encodeURIComponent(id)}`, "PUT", { ...kind, action: action ?? "" })
      .then(() => {
        loadTouchKinds()
        return undefined
      })
      .catch((error: unknown) =>
        error instanceof InstanceFetchError || error instanceof Error ? error.message : String(error),
      )
  }
  const removeTouch = (id: string) =>
    instanceCall(`api/touch/${encodeURIComponent(id)}`, "DELETE")
      .then(loadTouchKinds)
      .catch(() => undefined)
  const editTouch = (kind: { readonly id: string } | undefined) => {
    const listed = kind === undefined ? undefined : touchKinds()?.find((item) => item.id === kind.id)
    void dialog.show(() => (
      <TouchEditor kind={listed} onSave={saveTouch} onRemove={removeTouch} onDismiss={() => dialog.close()} />
    ))
  }
  const touchBubbles = createTouchBubbles()
  const [restraint, setRestraint] = createSignal<{ readonly held: boolean; readonly muted: boolean }>({ held: false, muted: false })
  const loadRestraint = () => {
    const sessionID = props.controls.session.id
    if (!sessionID || touchOfficer() === undefined) return setRestraint({ held: false, muted: false })
    void instanceCall<{ held: boolean; muted: boolean }>(`api/session/${encodeURIComponent(sessionID)}/restraint`, "GET")
      .then((answer) => answer && setRestraint({ held: answer.held, muted: answer.muted }))
      .catch(() => undefined)
  }
  createEffect(on([() => props.controls.session.id, touchOfficer], loadRestraint))
  onMount(() => {
    const unsubscribe = serverSDK().event.listen((event) => {
      const type = event.details.type as string
      if (type === "session.visceral.restrained") {
        const restrained = event.details.properties as { sessionID?: string; held?: boolean; muted?: boolean }
        if (restrained.sessionID === props.controls.session.id)
          setRestraint({ held: restrained.held === true, muted: restrained.muted === true })
        return
      }
      if (type !== "session.visceral.touched") return
      const touched = event.details.properties as { sessionID?: string; touch?: string; manner?: string }
      if (touched.sessionID !== props.controls.session.id || touchOfficer() === undefined) return
      touchBubbles.show(String(touched.touch ?? ""), touched.manner)
      loadRestraint()
    })
    onCleanup(unsubscribe)
  })
  const sendTouch = (touch: { readonly id: string }, manner: Touch.Manner) => {
    const sessionID = props.controls.session.id
    const http = serverSDK().server.http
    if (!sessionID || !http) return
    void instanceFetch<{ felt: boolean; held?: boolean; muted?: boolean }>(http, {
      route: `api/session/${encodeURIComponent(sessionID)}/touch`,
      method: "POST",
      directory: sdk().directory,
      directoryVia: "header",
      timeoutMs: 15_000,
      body: { touch: touch.id, manner },
    })
      .then((answer) => {
        if (!answer?.felt) showToast({ variant: "error", title: language.t("prompt.touch.notFelt") })
        if (answer?.held !== undefined && answer.muted !== undefined) setRestraint({ held: answer.held, muted: answer.muted })
      })
      .catch((error: unknown) =>
        showToast({
          variant: "error",
          title: language.t("prompt.touch.failed"),
          description: error instanceof Error ? error.message : String(error),
        }),
      )
  }
  return (
    <div class="relative size-full flex flex-col gap-0">
      <TouchBubbles bubbles={touchBubbles.bubbles()} name={touchOfficer()?.name} />
      <Show when={restraint().held || restraint().muted}>
        <div data-slot="prompt-restraint" class="flex shrink-0 gap-1 px-2 pb-1">
          <Show when={restraint().held}>
            <span
              data-restraint="held"
              title={language.t("prompt.restraint.held.hint")}
              class="rounded-full border border-[#d4af37]/60 bg-[#24123a]/90 px-2 py-0.5 text-[11px] font-medium text-[#f0d27a]"
            >
              🫷 {language.t("prompt.restraint.held")}
            </span>
          </Show>
          <Show when={restraint().muted}>
            <span
              data-restraint="muted"
              title={language.t("prompt.restraint.muted.hint")}
              class="rounded-full border border-[#d4af37]/60 bg-[#24123a]/90 px-2 py-0.5 text-[11px] font-medium text-[#f0d27a]"
            >
              🤫 {language.t("prompt.restraint.muted")}
            </span>
          </Show>
        </div>
      </Show>
      <PromptConnectionBoundary
        attempt={reconnectingAttempt()}
        text={(attempt) => language.t("app.connection.promptReconnecting", { attempt })}
      >
        <Show when={promptLoadSucceeded() === false}>
          <div
            data-slot="prompt-draft-unavailable"
            role="status"
            class="px-1 pb-1.5 text-[12px] leading-4 text-v2-text-text-faint"
          >
            {language.t("prompt.draft.unavailable")}
          </div>
        </Show>
        <div class="flex flex-col gap-3">
          <DockShellForm
            data-component={newSession() ? "session-new-composer" : "session-composer"}
            onSubmit={submit}
            classList={{
              "group/prompt-input min-h-[96px] w-full rounded-xl bg-v2-background-bg-base shadow-[var(--v2-elevation-raised)]": true,
              "border-icon-info-active border-dashed": store.draggingType !== null,
              [props.class ?? ""]: !!props.class,
            }}
          >
            <ComposerAttachmentsTray state={attachmentsTrayState()} />
            <div class="flex items-end">
              <div
                class="relative min-h-[52px] min-w-0 flex-1"
                onMouseDown={(e) => {
                  const target = e.target
                  if (!(target instanceof HTMLElement)) return
                  if (target.closest('[data-action^="prompt-"]')) return
                  editorRef?.focus()
                }}
              >
                <ComposerEditorSurface
                  state={{
                    mode: store.mode,
                    ariaLabel: designPlaceholder(),
                    placeholder: designPlaceholder(),
                    placeholderComponent: newSession() ? "session-new-design-text" : "session-composer-text",
                    dirty: prompt.dirty(),
                    scrollClass: "relative max-h-[180px] overflow-y-auto no-scrollbar",
                    editorClass:
                      "min-h-[52px] w-full px-4 pt-4 pb-2 focus:outline-none whitespace-pre-wrap leading-5 text-[13px] font-[440] text-v2-text-text-base",
                    placeholderClass:
                      "absolute top-0 inset-x-0 px-4 pt-4 pointer-events-none whitespace-nowrap truncate leading-5 text-[13px] font-[440] text-v2-text-text-faint [font-family:Inter,var(--font-family-sans)]",
                    setScrollRef: (el) => (scrollRef = el),
                    setEditorRef: (el) => {
                      editorRef = el
                      props.ref?.(el)
                    },
                    onInput: handleInput,
                    onPaste: handlePaste,
                    onCompositionStart: handleCompositionStart,
                    onCompositionEnd: handleCompositionEnd,
                    onBlur: handleBlur,
                    onKeyDown: handleKeyDown,
                  }}
                />
              </div>
              {/* Send/Stop sits beside the editor (Claude Code / ChatGPT style) instead of on the
                controls row, so the pickers below own the full width and never collide with it
                on narrow / phone widths. */}
              <div class="shrink-0 self-end p-2">
                <TooltipV2 placement="top" inactive={!working() && blank() && !resuming()} value={tip()}>
                  <IconButtonV2
                    data-action="prompt-submit"
                    type="submit"
                    disabled={!working() && blank() && !resuming()}
                    onClick={(event) => {
                      const shown = shownButton()
                      const snapshot = {
                        sessionID: props.controls.session.id,
                        shown,
                        working: working(),
                        blank: blank(),
                        resuming: resuming(),
                      } as const
                      if (!stopping()) {
                        pushStopLedger({ ...snapshot, action: working() ? "submit-send" : "submit-path" })
                        return
                      }
                      pushStopLedger({ ...snapshot, action: "abort" })
                      event.preventDefault()
                      void abort()
                    }}
                    tabIndex={store.mode === "normal" ? undefined : -1}
                    icon={
                      stopFlight() ? (
                        <Spinner class="size-4" />
                      ) : (
                        <IconV2
                          name={
                            stopping()
                              ? "stop"
                              : resuming()
                                ? "play"
                                : store.mode === "shell"
                                  ? "arrow-undo-down"
                                  : "arrow-up"
                          }
                        />
                      )
                    }
                    variant="contrast"
                    class="size-7 rounded-md p-[6px] text-v2-icon-icon-muted shadow-[var(--v2-elevation-button-contrast)] disabled:opacity-50"
                    style={{
                      "background-image":
                        "linear-gradient(180deg,var(--v2-alpha-light-20) 0%,var(--v2-alpha-light-0) 100%),linear-gradient(90deg,var(--v2-background-bg-contrast) 0%,var(--v2-background-bg-contrast) 100%)",
                    }}
                    aria-label={
                      stopping() || stopFlight()
                        ? language.t("prompt.action.stop")
                        : resuming()
                          ? language.t("prompt.action.resume")
                          : language.t("prompt.action.send")
                    }
                  />
                </TooltipV2>
              </div>
            </div>
            {/* The composer controls WRAP to a second line rather than overflow or get clipped when
              the chat pane is narrow (phone) — every chip stays visible, none is cut by the
              right edge. Each control keeps its own width ([&>*]:shrink-0) so it wraps whole. */}
            <div class="flex min-h-11 flex-wrap items-center gap-y-1 px-2 py-1 [&>*]:shrink-0">
              {fileAttachmentInput()}
              <TooltipV2
                placement="top"
                value={
                  <>
                    {language.t("prompt.action.attachFile")}
                    <span class="text-v2-text-text-faint"> · {language.t("prompt.action.attachFile.scope")}</span>
                    <KeybindV2 keys={command.keybindParts("file.attach")} variant="neutral" />
                  </>
                }
              >
                <IconButtonV2
                  data-action="prompt-attach"
                  type="button"
                  icon={<IconV2 name="plus" />}
                  variant="ghost-muted"
                  class="size-7 rounded-md p-[6px] text-v2-icon-icon-muted"
                  style={buttons()}
                  onClick={pick}
                  disabled={store.mode !== "normal"}
                  tabIndex={store.mode === "normal" ? undefined : -1}
                  aria-label={language.t("prompt.action.attachFile")}
                />
              </TooltipV2>
              <ComposerEmojiPicker
                style={buttons()}
                disabled={store.mode !== "normal"}
                onPick={(emoji) => addPart({ type: "text", content: emoji, start: 0, end: 0 })}
              />
              <Show when={touchOfficer()}>
                {(officer) => (
                  <ComposerTouchPalette
                    style={buttons()}
                    name={officer().name}
                    kinds={touchKinds()}
                    onEdit={editTouch}
                    onTouch={sendTouch}
                  />
                )}
              </Show>
              <ComposerVoiceInput
                style={buttons()}
                disabled={store.mode !== "normal"}
                onText={(text) => {
                  addPart({ type: "text", content: `${text} `, start: 0, end: 0 })
                }}
              />
              {props.toolbar}
              <ComposerControlsRow
                state={{
                  sessionControls: newSession() || !!props.controls.session?.id,
                  agentVisible: props.controls.agent.visible,
                  features: featuresControlState(),
                  agent: agentControlState(),
                }}
              />
              <Show when={!providersLoading() && store.mode !== "shell" && showVariantControl()}>
                <ComposerVariantControl
                  state={{
                    revealOnHoverOnly: !props.controls.model.selection.variant.current() && !store.variantOpen,
                    shouldAnimate: providersShouldFadeIn(),
                    variants: variants(),
                    current: props.controls.model.selection.variant.current(),
                    style: control(),
                    set: (variant) => {
                      props.controls.model.selection.variant.set(variant)
                      restoreFocus()
                    },
                    onOpenChange: (open) => setStore("variantOpen", open),
                  }}
                />
              </Show>
              {/* The context gauge (owner 2026-07-22): a Claude Code-style pie showing how full
                  the model's context window is — colored amber/red as it fills so context
                  trouble is visible BEFORE it bites. Session-scoped (drafts have no context
                  yet); clicking opens the session's Context tab. Lives on the controls row with
                  the other chips (the submit button moved up beside the editor, 2026-07-24). */}
              <Show when={props.controls.session?.id}>
                <SessionContextUsage buttonAppearance="v2" placement="top" />
              </Show>
              <Show when={props.controls.session?.id}>{(sessionID) => <TeamChatButton sessionID={sessionID()} />}</Show>
              <Show when={props.controls.session?.id}>
                {(sessionID) => <SessionActivityIndicators sessionID={sessionID()} />}
              </Show>
            </div>
          </DockShellForm>
        </div>
      </PromptConnectionBoundary>
    </div>
  )
}
