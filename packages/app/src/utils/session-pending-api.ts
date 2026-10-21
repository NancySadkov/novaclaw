import { createSignal } from "solid-js"
import type { ServerConnection } from "@/context/server"
import { instanceFetch } from "@/utils/instance-fetch"


export interface PendingPrompt {
  id: string
  text: string
  delivery: "steer" | "queue"
  editable: boolean
  timeCreated: number
  origin?: {
    via: string
    sessionID?: string
    label?: string
    relation?: string
    turn?: "ask" | "answer" | "announce"
    announce?: boolean
    conversation?: string
    participants?: string[]
  }
}

const [kicks, setKicks] = createSignal(0)

export const pendingPromptsKick = kicks

export const kickPendingPrompts = () => setKicks((value) => value + 1)

export async function fetchPendingPrompts(
  server: ServerConnection.HttpBase,
  input: { directory: string; sessionID: string },
): Promise<PendingPrompt[]> {
  const body = await instanceFetch<{ data?: PendingPrompt[] }>(server, {
    route: `api/session/${input.sessionID}/pending`,
    directory: input.directory,
    directoryVia: "header",
  })
  if (!body.data) throw new Error("Pending prompt response is missing data.")
  return body.data
}

export async function cancelPendingPrompt(
  server: ServerConnection.HttpBase,
  input: { directory: string; sessionID: string; messageID: string },
): Promise<boolean> {
  const body = await instanceFetch<{ data: boolean }>(server, {
    method: "DELETE",
    route: `api/session/${encodeURIComponent(input.sessionID)}/pending/${encodeURIComponent(input.messageID)}`,
    directory: input.directory,
    directoryVia: "header",
  })
  return body.data
}
