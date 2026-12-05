import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import type { Prompt } from "@/context/prompt"

let createPromptSubmit: typeof import("./submit").createPromptSubmit
let sendFollowupDraft: typeof import("./submit").sendFollowupDraft

const createdClients: string[] = []
const createdSessions: string[] = []
const optimistic: Array<{
  directory?: string
  sessionID?: string
  message: {
    agent: string
    model: { providerID: string; modelID: string }
    variant?: string
  }
}> = []
const optimisticSeeded: boolean[] = []
const storedSessions: Record<string, Array<{ id: string; title?: string }>> = {}
const optimisticEchoes: unknown[][] = []
const forgottenEchoes: unknown[][] = []
const promoted: Array<{ directory: string; sessionID: string }> = []
const sentShell: string[] = []
const syncedDirectories: string[] = []
const promotedDrafts: Array<{ draftID: string; server: string; sessionId: string }> = []
const promptedVariants: Array<string | undefined> = []
const toasts: Array<{ title?: string; description?: string }> = []
const navigated: string[] = []
let promptLanded: string | undefined

let params: { id?: string } = {}
let composerSession: string | undefined
let search: { draftId?: string } = {}
let selected = "/repo/worktree-a"
let variant: string | undefined
let interruptError: Error | undefined
let interruptCalls = 0
let human = false
let modelAvailable = true
let promptCalls = 0

const TYPED: Prompt = [{ type: "text", content: "ls", start: 0, end: 2 }]
let promptValue: Prompt = TYPED
const prompt = {
  ready: Object.assign(() => true, { promise: Promise.resolve(true) }),
  current: () => promptValue,
  cursor: () => 0,
  dirty: () => true,
  reset: () => undefined,
  set: () => undefined,
  context: {
    add: () => undefined,
    remove: () => undefined,
    removeComment: () => undefined,
    updateComment: () => undefined,
    replaceComments: () => undefined,
    items: () => [],
  },
  capture: () => prompt,
}

const clientFor = (directory: string) => {
  createdClients.push(directory)
  return {
    v2: {
      session: {
        create: async () => {
          createdSessions.push(directory)
          return {
            data: {
              data: {
                id: `session-${createdSessions.length}`,
                title: `New session ${createdSessions.length}`,
              },
            },
          }
        },
        prompt: async () => {
          promptCalls++
          return { data: promptLanded === undefined ? undefined : { data: { sessionID: promptLanded } } }
        },
        command: async () => ({ data: undefined }),
        interrupt: async () => {
          interruptCalls++
          if (interruptError) throw interruptError
          return { data: undefined }
        },
        switchModel: async (input: { model?: { variant?: string } }) => {
          promptedVariants.push(input?.model?.variant)
          return { data: undefined }
        },
        switchAgent: async () => ({ data: undefined }),
        shell: async () => {
          sentShell.push(directory)
          return { data: undefined }
        },
      },
    },
    worktree: {
      create: async () => ({ data: { directory: `${directory}/new` } }),
    },
  }
}

beforeAll(async () => {
  const rootClient = clientFor("/repo/main")

  mock.module("@solidjs/router", () => ({
    useNavigate: () => (to: string) => {
      navigated.push(to)
    },
    useParams: () => params,
    useLocation: () => ({}),
    useSearchParams: () => [search, () => undefined],
  }))

  mock.module("@novaclaw/sdk/v2/client", () => ({
    createNovaclawClient: (input: { directory: string }) => {
      createdClients.push(input.directory)
      return clientFor(input.directory)
    },
  }))

  mock.module("@/utils/toast", () => ({
    ToastRegion: () => null,
    showToast: (options: { title?: string; description?: string }) => {
      toasts.push(options)
      return 0
    },
  }))

  mock.module("@novaclaw/core/util/encode", () => ({
    base64Encode: (value: string) => value,
  }))

  mock.module("@/context/local", () => ({
    useLocal: () => ({
      model: {
        current: () => (modelAvailable ? { id: "model", provider: { id: "provider" } } : undefined),
        override: () => ({ providerID: "provider", modelID: "model" }),
        variant: { current: () => variant },
      },
      agent: {
        current: () => ({ name: human ? "owner" : "agent" }),
      },
      strict: {
        current: () => undefined,
        set: () => {},
      },
      features: {
        current: () => undefined,
        set: () => {},
      },
      mode: {
        current: () => undefined,
        set: () => {},
      },
      session: {
        promote(directory: string, sessionID: string) {
          promoted.push({ directory, sessionID })
        },
      },
    }),
  }))

  mock.module("@/context/server", () => ({
    useServer: () => ({ key: "server-key" }),
  }))

  mock.module("@/context/tabs", () => ({
    useTabs: () => ({
      draft: () => ({ server: "project-server" }),
      promoteDraft: (draftID: string, session: { server: string; sessionId: string }) => {
        promotedDrafts.push({ draftID, ...session })
      },
    }),
  }))

  mock.module("@/context/prompt", () => ({
    usePrompt: () => prompt,
  }))

  mock.module("@/context/layout", () => ({
    useLayout: () => ({
      handoff: {
        setTabs: () => undefined,
      },
    }),
  }))

  mock.module("@/context/sdk", () => ({
    useSDK: () => {
      const sdk = {
        scope: "local",
        directory: "/repo/main",
        client: rootClient,
        url: "http://localhost:4096",
        createClient(opts: any) {
          return clientFor(opts.directory)
        },
      }
      return () => sdk
    },
  }))

  mock.module("@/context/sync", () => ({
    useSync: () => () => ({
      data: { command: [] },
      session: {
        optimistic: {
          add: (value: {
            directory?: string
            sessionID?: string
            message: { agent: string; model: { providerID: string; modelID: string; variant?: string } }
          }) => {
            optimistic.push(value)
            optimisticSeeded.push(
              !!value.directory &&
                !!value.sessionID &&
                !!storedSessions[value.directory]?.find((item) => item.id === value.sessionID)?.title,
            )
          },
          remove: () => undefined,
        },
      },
      set: () => undefined,
    }),
  }))

  mock.module("@/context/server-sync", () => ({
    loadMcpQuery: () => ({ queryKey: [] }),
    useServerSync: () => () => ({
      session: {
        remember: () => undefined,
        set: () => undefined,
        get: () => undefined,
      },
      nativeMessages: {
        optimistic: (...args: unknown[]) => {
          optimisticEchoes.push(args)
        },
        forget: (...args: unknown[]) => {
          forgottenEchoes.push(args)
        },
      },
      child: (directory: string) => {
        syncedDirectories.push(directory)
        storedSessions[directory] ??= []
        return [
          { session: storedSessions[directory] },
          (...args: unknown[]) => {
            if (args[0] !== "session") return
            const next = args[1]
            if (typeof next === "function") {
              storedSessions[directory] = next(storedSessions[directory]) as Array<{ id: string; title?: string }>
              return
            }
            if (Array.isArray(next)) {
              storedSessions[directory] = next as Array<{ id: string; title?: string }>
            }
          },
        ]
      },
    }),
  }))

  mock.module("@/context/platform", () => ({
    usePlatform: () => ({
      fetch: fetch,
    }),
  }))

  mock.module("@/context/language", () => ({
    useLanguage: () => ({
      t: (key: string) => key,
    }),
  }))

  const mod = await import("./submit")
  createPromptSubmit = mod.createPromptSubmit
  sendFollowupDraft = mod.sendFollowupDraft
})

beforeEach(() => {
  createdClients.length = 0
  createdSessions.length = 0
  optimistic.length = 0
  optimisticSeeded.length = 0
  promoted.length = 0
  promotedDrafts.length = 0
  promptedVariants.length = 0
  params = {}
  composerSession = undefined
  search = {}
  sentShell.length = 0
  syncedDirectories.length = 0
  selected = "/repo/worktree-a"
  variant = undefined
  interruptError = undefined
  interruptCalls = 0
  human = false
  modelAvailable = true
  promptCalls = 0
  toasts.length = 0
  for (const key of Object.keys(storedSessions)) delete storedSessions[key]
})

describe("prompt submit worktree selection", () => {
  test("the human can save a message without any configured model", async () => {
    human = true
    modelAvailable = false
    composerSession = "session-owner"
    const submit = createPromptSubmit({
      prompt,
      info: () => ({ id: "session-owner" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
    })
    await submit.handleSubmit({ preventDefault() {} } as Event)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(promptCalls).toBe(1)
    expect(toasts).toEqual([])
    expect(promptedVariants).toEqual([])
  })
  test("reports interrupt failures", async () => {
    composerSession = "session-1"
    interruptError = new Error("interrupt unavailable")
    const submit = createPromptSubmit({
      prompt,
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      mode: () => "normal",
      working: () => true,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
    })

    await submit.abort()

    expect(toasts).toEqual([{ title: "common.requestFailed", description: "interrupt unavailable" }])
  })

  test("🔴 Enter on an empty composer never stops a working colleague; only the Stop button and Escape do", async () => {
    composerSession = "session-1"
    let pageStops = 0
    const before = promptCalls
    promptValue = []
    const submit = createPromptSubmit({
      prompt,
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      mode: () => "normal",
      working: () => true,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: () => 0,
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
      stopSession: async () => {
        pageStops++
      },
    })

    try {
      await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    } finally {
      promptValue = TYPED
    }

    expect(pageStops).toBe(0)
    expect(interruptCalls).toBe(0)
    expect(promptCalls).toBe(before)
  })

  test("the session page owns one stop request for the button and Escape", async () => {
    composerSession = "session-1"
    let pageStops = 0
    const submit = createPromptSubmit({
      prompt,
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      mode: () => "normal",
      working: () => true,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
      stopSession: async () => {
        pageStops++
      },
    })

    await submit.abort()

    expect(pageStops).toBe(1)
    expect(interruptCalls).toBe(0)
  })

  test("🔴 stops the session the composer renders even when the route names a colleague", async () => {
    composerSession = "ses_daedalus"
    params = {}
    let stopped: string | undefined
    const submit = createPromptSubmit({
      prompt,
      info: () => ({ id: "ses_daedalus" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      mode: () => "normal",
      working: () => true,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
      stopSession: async () => {
        stopped = composerSession
      },
    })

    await submit.abort()

    expect(stopped).toBe("ses_daedalus")
    expect(interruptCalls).toBe(0)
  })

  test("refuses to send shell input carrying an attachment, and says so", async () => {
    const image = {
      type: "image" as const,
      id: "img-1",
      filename: "shot.png",
      mime: "image/png",
      dataUrl: "data:image/png;base64,iVBORw0KGgo=",
    }
    const submit = createPromptSubmit({
      prompt,
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [image],
      commentCount: () => 0,
      mode: () => "shell",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)

    expect(sentShell).toEqual([])
    expect(toasts).toEqual([
      {
        title: "prompt.toast.attachmentsUnsupportedHere.title",
        description: "prompt.toast.attachmentsUnsupportedHere.description",
      },
    ])
  })

  test("🔴 a chat is sent from the folder it lives in, not the folder the route names", async () => {
    composerSession = "ses_lacedaemon"
    params = {}
    const submit = createPromptSubmit({
      prompt,
      info: () => ({ id: "ses_lacedaemon", location: { directory: "/repo/other" } }),
      imageAttachments: () => [],
      commentCount: () => 0,
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
    })

    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(toasts).toEqual([])
    expect(promptCalls).toBe(1)
    expect(createdClients).toContain("/repo/other")
  })

  test("reads the latest worktree accessor value per submit", async () => {
    const submit = createPromptSubmit({
      prompt,
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      mode: () => "shell",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)
    selected = "/repo/worktree-b"
    await submit.handleSubmit(event)

    expect(createdClients).toEqual(["/repo/worktree-a", "/repo/worktree-b"])
    expect(createdSessions).toEqual(["/repo/worktree-a", "/repo/worktree-b"])
    expect(sentShell).toEqual(["/repo/worktree-a", "/repo/worktree-b"])
    expect(syncedDirectories).toEqual(["/repo/worktree-a", "/repo/worktree-a", "/repo/worktree-b", "/repo/worktree-b"])
    expect(promoted).toEqual([
      { directory: "/repo/worktree-a", sessionID: "session-1" },
      { directory: "/repo/worktree-b", sessionID: "session-2" },
    ])
    expect(syncedDirectories).toEqual(["/repo/worktree-a", "/repo/worktree-a", "/repo/worktree-b", "/repo/worktree-b"])
  })

  test("promotes drafts using the selected project's server", async () => {
    search = { draftId: "draft-1" }
    const submit = createPromptSubmit({
      prompt,
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)

    expect(promotedDrafts).toEqual([{ draftID: "draft-1", server: "project-server", sessionId: "session-1" }])
  })

  test("includes the selected variant on optimistic prompts", async () => {
    composerSession = "session-1"
    variant = "high"

    const submit = createPromptSubmit({
      prompt,
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(promptedVariants).toEqual(["high"])
  })

  test("seeds new sessions before optimistic prompts are added", async () => {
    const submit = createPromptSubmit({
      prompt,
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)

    expect(storedSessions["/repo/worktree-a"]).toEqual([{ id: "session-1", title: "New session 1" }])
  })

  test("🔴 a prompt the kernel resolved elsewhere takes the view with it", async () => {
    composerSession = "session-1"
    promptLanded = "ses_landed"

    const submit = createPromptSubmit({
      prompt,
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(navigated.some((to) => to.endsWith("/session/ses_landed"))).toBe(true)
    expect(forgottenEchoes.some((call) => call[0] === "session-1")).toBe(true)
  })

  test("CONTROL — a prompt that landed where it was sent navigates nowhere", async () => {
    composerSession = "session-1"
    promptLanded = "session-1"
    navigated.length = 0

    const submit = createPromptSubmit({
      prompt,
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      sessionID: () => composerSession,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(navigated).toEqual([])
  })

describe("the pending echo of a sent message", () => {
  test("carries the attached images, so the bubble shows them before the server confirms", async () => {
    const echoes: unknown[] = []
    const dataUrl = "data:image/png;base64,iVBORw0KGgo="
    await sendFollowupDraft({
      client: {} as never,
      serverSync: {
        session: { set: () => undefined, get: () => undefined },
        nativeMessages: { optimistic: (_session: string, message: unknown) => echoes.push(message), forget: () => undefined },
      } as never,
      sync: {} as never,
      draft: {
        sessionID: "session-images",
        sessionDirectory: "/project",
        prompt: [
          { type: "text", content: "look", start: 0, end: 4 },
          { type: "image", id: "img-1", filename: "shot.png", mime: "image/png", dataUrl },
        ],
        context: [],
        agent: "nova",
      },
      before: () => false,
    })
    expect(echoes).toHaveLength(1)
    expect((echoes[0] as { files?: unknown }).files).toEqual([{ uri: dataUrl, mime: "image/png", name: "shot.png" }])
  })

  test("a text-only message echoes no files", async () => {
    const echoes: unknown[] = []
    await sendFollowupDraft({
      client: {} as never,
      serverSync: {
        session: { set: () => undefined, get: () => undefined },
        nativeMessages: { optimistic: (_session: string, message: unknown) => echoes.push(message), forget: () => undefined },
      } as never,
      sync: {} as never,
      draft: {
        sessionID: "session-text",
        sessionDirectory: "/project",
        prompt: [{ type: "text", content: "hi", start: 0, end: 2 }],
        context: [],
        agent: "nova",
      },
      before: () => false,
    })
    expect(echoes).toHaveLength(1)
    expect(echoes[0]).not.toHaveProperty("files")
  })
})
})
