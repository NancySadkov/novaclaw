
import { ConfigAgent } from "@novaclaw/core/config/agent"
import * as Timestamp from "@novaclaw/schema/time"
import type { AgentLike } from "./contacts"
import { chatFor, type SessionLike, type UsageMinute } from "./roster-live"

type EveryKey<T> = { readonly [K in keyof Required<T>]: T[K] }

export const listAgents = async (
  sdk: {
    agent: {
      list: (parameters?: undefined, options?: { signal?: AbortSignal }) => Promise<{ data?: unknown; error?: unknown }>
    }
  },
  signal?: AbortSignal,
): Promise<AgentLike[]> => {
  const response = await sdk.agent.list(undefined, { signal })
  if (response.error !== undefined && response.error !== null) throw response.error
  const body = response.data as { readonly data?: unknown } | undefined
  const rows = (Array.isArray(body) ? body : (body?.data ?? [])) as ReadonlyArray<Record<string, unknown>>
  if (!Array.isArray(rows)) throw new Error("agent.list returned a body that is not a list of agents")
  const mapped = rows.flatMap((row) => {
    const id = typeof row["id"] === "string" ? row["id"] : undefined
    const mode = row["mode"]
    if (id === undefined || (mode !== "primary" && mode !== "subagent" && mode !== "all")) return []
    const text = (key: string) => (typeof row[key] === "string" ? (row[key] as string) : undefined)
    return [
      {
        id,
        mode,
        hidden: row["hidden"] === true,
        paused: row["paused"] === true,
        name: text("name"),
        title: text("title"),
        description: text("description"),
        superior: text("superior"),
        personality: text("personality"),
        system: text("system"),
        model:
          typeof (row["model"] as { providerID?: unknown } | undefined)?.providerID === "string"
            ? (row["model"] as { providerID: string; id: string })
            : undefined,
        avatar: text("avatar"),
        workspace: text("workspace"),
        currentTask:
          row["currentTask"] && typeof row["currentTask"] === "object"
            ? (row["currentTask"] as { title: string; task: string })
            : undefined,
        color: text("color"),
        service: row["service"] === true,
        toolLabels: typeof row["toolLabels"] === "boolean" ? row["toolLabels"] : undefined,
        config: Object.fromEntries(
          Object.keys(ConfigAgent.Info.fields)
            .filter((key) => row[key] !== undefined && row[key] !== null)
            .map((key) => [key, row[key]]),
        ),
      } satisfies EveryKey<AgentLike>,
    ]
  })
  if (mapped.length === 0) throw new Error("agent.list returned no agents — an instance always has at least Nova")
  return mapped
}

import { agentChatRefusal } from "@/utils/server-errors"

export const listSessions = async (sdk: {
  session: { list: () => Promise<{ data?: unknown }> }
}): Promise<SessionLike[]> => {
  const response = await sdk.session.list()
  const body = response.data as { readonly data?: unknown } | undefined
  const rows = (Array.isArray(body) ? body : (body?.data ?? [])) as ReadonlyArray<Record<string, unknown>>
  if (!Array.isArray(rows)) return []
  return rows.flatMap((row) => {
    const id = typeof row["id"] === "string" ? row["id"] : undefined
    const time = row["time"] as { created?: unknown; updated?: unknown; archived?: unknown } | undefined
    const created = Timestamp.toEpochMillis(time?.created)
    if (id === undefined || created === undefined) return []
    const text = (key: string) => (typeof row[key] === "string" ? (row[key] as string) : undefined)
    const updated = Timestamp.toEpochMillis(time?.updated)
    const archived = Timestamp.toEpochMillis(time?.archived)
    return [
      {
        id,
        parentID: text("parentID"),
        agent: text("agent"),
        type:
          row["type"] === "interactive" || row["type"] === "sub-agent" || row["type"] === "goal-oriented"
            ? row["type"]
            : undefined,
        title: text("title"),
        location:
          typeof (row["location"] as { directory?: unknown } | undefined)?.directory === "string"
            ? { directory: (row["location"] as { directory: string }).directory }
            : undefined,
        tokens: row["tokens"] as SessionLike["tokens"],
        time: {
          created,
          ...(updated === undefined ? {} : { updated }),
          ...(archived === undefined ? {} : { archived }),
        },
      } satisfies EveryKey<SessionLike>,
    ]
  })
}

export const listUsage = async (
  sdk: { agent: { usageMany: (input: { agentIDs: readonly string[] }) => Promise<{ data?: unknown }> } },
  agentIDs: readonly string[],
): Promise<Record<string, readonly UsageMinute[]>> => {
  const result: Record<string, readonly UsageMinute[]> = Object.fromEntries(agentIDs.map((id) => [id, []]))
  if (agentIDs.length === 0) return result
  try {
    const response = await sdk.agent.usageMany({ agentIDs })
    const body = response.data as { readonly data?: unknown } | undefined
    const payload = body !== undefined && !Array.isArray(body) && body.data !== undefined ? body.data : body
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return result
    for (const agentID of agentIDs) {
      const rows = (payload as Record<string, unknown>)[agentID]
      if (!Array.isArray(rows)) continue
      result[agentID] = rows.flatMap((row) =>
        row !== null &&
        typeof row === "object" &&
        typeof row["minute"] === "number" &&
        typeof row["generated"] === "number"
          ? [{ minute: row["minute"], generated: row["generated"] }]
          : [],
      )
    }
  } catch {
    // A failed batch dims every rate, but must not reject the Contacts roster itself.
  }
  return result
}

export const startChat = async (
  sdk: { session: { create: (input: Record<string, unknown>) => Promise<{ data?: unknown }> } },
  input: { readonly agentID: string; readonly title: string },
): Promise<string | undefined> => {
  const response = await sdk.session.create({ agent: input.agentID, title: input.title })
  const body = response.data as { readonly data?: { readonly id?: unknown }; readonly id?: unknown } | undefined
  const id = body?.data?.id ?? body?.id
  return typeof id === "string" ? id : undefined
}

export interface OfficerChat {
  readonly id: string
  readonly directory?: string
}

const officerChatCache = new Map<string, OfficerChat>()

const cacheKey = (serverKey: string, agentID: string) => `${serverKey}\n${agentID}`

export const rememberOfficerChat = (
  serverKey: string,
  agentID: string,
  sessionID: string,
  directory?: string,
): void => {
  const previous = officerChatCache.get(cacheKey(serverKey, agentID))
  officerChatCache.set(cacheKey(serverKey, agentID), {
    id: sessionID,
    directory: directory ?? (previous?.id === sessionID ? previous.directory : undefined),
  })
}

export const cachedOfficerChat = (serverKey: string, agentID: string): OfficerChat | undefined =>
  officerChatCache.get(cacheKey(serverKey, agentID))

type OfficerChatAnswer =
  | { readonly kind: "chat"; readonly id: string; readonly directory: string }
  | { readonly kind: "no_chat" }
  | { readonly kind: "no_agent" }

const officerChat = async (
  sdk: { agent: { chat: (input: { agentID: string }) => Promise<unknown> } },
  agentID: string,
): Promise<OfficerChatAnswer> => {
  try {
    const response = (await sdk.agent.chat({ agentID })) as {
      data?: { data?: { id?: string; directory?: string } }
    }
    const chat = response?.data?.data
    if (!chat?.id) throw new Error(`the instance answered ${agentID}'s chat with no id`)
    return { kind: "chat", id: chat.id, directory: chat.directory ?? "" }
  } catch (error) {
    const refusal = agentChatRefusal(error, agentID)
    if (refusal) return { kind: refusal === "agent_not_found" ? "no_agent" : "no_chat" }
    throw error
  }
}

export const resolveOfficerChat = async (
  sdk: {
    agent: { chat: (input: { agentID: string }) => Promise<unknown> }
  } & Parameters<typeof startChat>[0],
  input: {
    readonly agentID: string
    readonly title?: string | undefined
    readonly create?: boolean | undefined
    readonly serverKey?: string | undefined
  },
): Promise<string | undefined> => {
  const answer = await officerChat(sdk, input.agentID)
  if (answer.kind === "chat") {
    if (input.serverKey !== undefined) rememberOfficerChat(input.serverKey, input.agentID, answer.id, answer.directory)
    return answer.id
  }
  if (answer.kind === "no_agent") return undefined
  if (input.create === false) return undefined
  const created = await startChat(sdk, { agentID: input.agentID, title: input.title ?? input.agentID })
  if (created !== undefined && input.serverKey !== undefined)
    rememberOfficerChat(input.serverKey, input.agentID, created)
  return created
}