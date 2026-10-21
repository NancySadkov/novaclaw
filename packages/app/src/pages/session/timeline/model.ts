import type { SessionMessage, SessionMessageUser } from "@novaclaw/sdk/v2/client"
import { createEffect, createMemo, createSignal, type Accessor } from "solid-js"
import { useServerSync } from "@/context/server-sync"
import { selectVisibleMessages } from "@/pages/session/revert-view"
import { same } from "@/utils/same"

const emptyUserMessages: SessionMessageUser[] = []

export interface TimelineOutcome {
  readonly loading: boolean
  readonly error: unknown
}

export function createTimelineModel(input: {
  sessionID: Accessor<string | undefined>
  revertMessageID: Accessor<string | undefined>
}) {
  const serverSync = useServerSync()

  const [outcome, setOutcome] = createSignal<TimelineOutcome>({ loading: false, error: undefined })
  let run = 0

  const read = async (id: string): Promise<void> => {
    const mine = ++run
    setOutcome({ loading: true, error: undefined })
    try {
      await serverSync().nativeMessages.load(id)
      if (mine !== run) return
      setOutcome({ loading: false, error: undefined })
    } catch (error) {
      if (mine !== run) return
      console.error("timeline message load failed", error)
      setOutcome({ loading: false, error: error ?? new Error("This conversation could not be read.") })
    }
  }

  createEffect(() => {
    const id = input.sessionID()
    if (!id) return
    void read(id)
  })

  const messages = createMemo<readonly SessionMessage[]>(() => {
    const id = input.sessionID()
    return id ? (serverSync().nativeMessages.messages(id) ?? []) : []
  })
  const ready = createMemo(() => {
    const id = input.sessionID()
    return !id || serverSync().nativeMessages.messages(id) !== undefined
  })
  const userMessages = createMemo(() => selectUserMessages(messages()), emptyUserMessages, { equals: same })
  const visibleUserMessages = createMemo(
    () => selectVisibleUserMessages(userMessages(), input.revertMessageID()),
    emptyUserMessages,
    { equals: same },
  )

  const retry = () => {
    const id = input.sessionID()
    if (!id) return
    void read(id)
  }

  return {
    history: {
      loadOlder: async (_options?: { before?: () => void; after?: (done: boolean) => void }) => {},
      loading: () => false,
      more: () => false,
    },
    lastUserMessage: createMemo(() => visibleUserMessages().at(-1)),
    messages,
    ready,
    userMessages,
    visibleUserMessages,
    outcome,
    failed: createMemo(() => outcome().error !== undefined),
    retry,
  }
}

export function selectUserMessages(messages: readonly SessionMessage[]) {
  return messages.filter((message): message is SessionMessageUser => message.type === "user")
}

export function selectVisibleUserMessages(messages: readonly SessionMessageUser[], revertMessageID?: string) {
  return selectVisibleMessages(messages, revertMessageID)
}
