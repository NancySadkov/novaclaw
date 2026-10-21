import type { SessionFeature } from "@novaclaw/schema/session-feature"
import type { ServerConnection } from "@/context/server"
import { instanceFetch } from "@/utils/instance-fetch"

type CallOptions = { readonly signal?: AbortSignal; readonly timeoutMs?: number }


export interface TrashEntry {
  readonly id: string
  readonly originalPath: string
  readonly trashedAt: number
  readonly type: "file" | "directory"
}

const call = <T>(
  server: ServerConnection.HttpBase,
  method: "GET" | "POST" | "PUT" | "DELETE",
  route: string,
  directory: string,
  body?: unknown,
  options?: CallOptions,
): Promise<T> => instanceFetch<T>(server, { method, route, directory, body, ...options })

export function fsWrite(
  server: ServerConnection.HttpBase,
  input: { directory: string; path: string; content: string },
) {
  return call<{ ok: true }>(server, "PUT", "file/content", input.directory, {
    path: input.path,
    content: input.content,
  })
}

export function fsMkdir(
  server: ServerConnection.HttpBase,
  input: { directory: string; path: string; exclusive?: boolean },
) {
  return call<{ ok: true }>(server, "POST", "file/mkdir", input.directory, {
    path: input.path,
    ...(input.exclusive === undefined ? {} : { exclusive: input.exclusive }),
  })
}

export function fsRename(server: ServerConnection.HttpBase, input: { directory: string; path: string; name: string }) {
  return call<{ path: string }>(server, "POST", "file/rename", input.directory, {
    path: input.path,
    name: input.name,
  })
}

export function fsTrash(server: ServerConnection.HttpBase, input: { directory: string; path: string }) {
  return call<TrashEntry>(server, "POST", "file/trash", input.directory, { path: input.path })
}

export function fsTrashList(server: ServerConnection.HttpBase, input: { directory: string }) {
  return call<TrashEntry[]>(server, "GET", "file/trash", input.directory)
}

export function fsTrashRestore(server: ServerConnection.HttpBase, input: { directory: string; id: string }) {
  return call<{ restoredPath: string }>(server, "POST", "file/trash/restore", input.directory, { id: input.id })
}

export interface ProbeResult {
  readonly status: "ok" | "unreachable" | "auth" | "model-missing" | "no-url" | "error"
  readonly latencyMs?: number
  readonly discoveryLatencyMs?: number
  readonly completionLatencyMs?: number
  readonly completionAttempts?: number
  readonly completed?: boolean
  readonly window?: number
  readonly limits?: Readonly<Record<string, { readonly context?: number; readonly output?: number }>>
  readonly detail?: string
  readonly models?: readonly string[]
  readonly baseURL?: string
  readonly capabilities?: {
    readonly choice: "native" | "prompted" | "chat-only" | "unknown"
    readonly rationale: string
    readonly outcomes: Readonly<
      Record<
        string,
        {
          readonly kind: "supported" | "unsupported" | "unknown"
          readonly fault?: "transport" | "auth" | "http" | "malformed" | "not-attempted" | "budget"
          readonly detail?: string
        }
      >
    >
  }
}

export function providerProbe(
  server: ServerConnection.HttpBase,
  input: {
    directory: string
    providerID: string
    modelID?: string
    baseURL?: string
    apiKey?: string
    authStyle?: "bearer" | "anthropic"
    capabilities?: boolean
    signal?: AbortSignal
  },
) {
  return call<ProbeResult>(
    server,
    "POST",
    `provider/${encodeURIComponent(input.providerID)}/probe`,
    input.directory,
    {
      ...(input.modelID === undefined ? {} : { modelID: input.modelID }),
      ...(input.baseURL === undefined ? {} : { baseURL: input.baseURL }),
      ...(input.apiKey === undefined ? {} : { apiKey: input.apiKey }),
      ...(input.authStyle === undefined ? {} : { authStyle: input.authStyle }),
      ...(input.capabilities === undefined ? {} : { capabilities: input.capabilities }),
    },
    { signal: input.signal, timeoutMs: input.capabilities === true ? 120_000 : 7_000 },
  )
}

export interface ProviderPreset {
  readonly name?: string
  readonly description?: string
  readonly baseURL?: string
  readonly keyURL?: string
  readonly api?: "@ai-sdk/openai" | "@ai-sdk/anthropic" | "@ai-sdk/openai-compatible"
  readonly authStyle?: "bearer" | "anthropic"
  readonly hidden?: boolean
}

export function providerPresets(server: ServerConnection.HttpBase, input: { directory: string; signal?: AbortSignal }) {
  return call<Record<string, ProviderPreset>>(server, "GET", "provider/presets", input.directory, undefined, {
    signal: input.signal,
    timeoutMs: 5_000,
  })
}

export interface LocalModelProfile {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly modelID: string
  readonly quant: string
  readonly license: string
  readonly sourceURL: string
  readonly downloadBytes: number
  readonly minimumMemoryBytes: number
  readonly workingMemoryBytes: number
  readonly contexts: readonly number[]
}

export interface LocalModelStatus {
  readonly supported: boolean
  readonly platform: string
  readonly profiles: readonly LocalModelProfile[]
  readonly stage:
    | "idle"
    | "checking"
    | "downloading-runtime"
    | "installing-runtime"
    | "downloading-model"
    | "installed"
    | "starting"
    | "ready"
    | "stopping"
    | "error"
  readonly profileID?: string
  readonly completed?: number
  readonly total?: number
  readonly message?: string
  readonly detail?: string
  readonly baseURL?: string
  readonly modelID?: string
  readonly context?: number
  readonly output?: number
  readonly pid?: number
  readonly ramBytes?: number
  readonly preflight?: {
    readonly ok: boolean
    readonly issues: readonly string[]
    readonly warnings: readonly string[]
    readonly memory?: { readonly freeBytes: number; readonly limitBytes: number }
    readonly disk?: { readonly freeBytes: number; readonly requiredBytes: number }
  }
  readonly recommendedContext: number
}

export function localModelStatus(
  server: ServerConnection.HttpBase,
  input: { directory: string; signal?: AbortSignal },
) {
  return call<LocalModelStatus>(server, "GET", "api/provider/local-models", input.directory, undefined, {
    signal: input.signal,
    timeoutMs: 15_000,
  })
}

export function localModelInstall(
  server: ServerConnection.HttpBase,
  input: { directory: string; profileID: string; context?: number },
) {
  return call<LocalModelStatus>(
    server,
    "POST",
    `api/provider/local-models/${encodeURIComponent(input.profileID)}/install`,
    input.directory,
    { ...(input.context === undefined ? {} : { context: input.context }) },
  )
}

export function localModelStop(server: ServerConnection.HttpBase, input: { directory: string }) {
  return call<LocalModelStatus>(server, "POST", "api/provider/local-models/stop", input.directory)
}

export interface ShellStatus {
  readonly platform: string
  readonly agentShell: string
  readonly bash: string | null
  readonly git: string | null
}

export function shellStatus(server: ServerConnection.HttpBase, input: { directory: string }) {
  return call<ShellStatus>(server, "GET", "shell/status", input.directory)
}

export interface OfflineStatus {
  readonly enabled: boolean
  readonly active: number
  readonly total: number
  readonly layers: ReadonlyArray<{
    readonly layer: number
    readonly name: string
    readonly active: boolean
    readonly detail?: string
  }>
}

export function offlineStatus(server: ServerConnection.HttpBase, input: { directory: string }) {
  return call<OfflineStatus>(server, "GET", "shell/offline", input.directory)
}

const sessionPost = (
  server: ServerConnection.HttpBase,
  directory: string,
  sessionID: string,
  segment: string,
  body: unknown,
): Promise<void> =>
  instanceFetch<void>(server, {
    method: "POST",
    route: `api/session/${sessionID}/${segment}`,
    directory,
    directoryVia: "header",
    body,
  })

export interface SessionExportResult {
  path: string
  messageCount: number
  running: boolean
}

export function exportSessionMarkdown(
  server: ServerConnection.HttpBase,
  input: { directory: string; sessionID: string; into?: string; filename?: string },
): Promise<SessionExportResult> {
  return instanceFetch<SessionExportResult>(server, {
    method: "POST",
    route: `api/session/${input.sessionID}/export-markdown`,
    directory: input.directory,
    directoryVia: "header",
    body: {
      ...(input.into ? { directory: input.into } : {}),
      ...(input.filename ? { filename: input.filename } : {}),
    },
  })
}

export function switchResponder(
  server: ServerConnection.HttpBase,
  input: { directory: string; sessionID: string; responder: "nova" | "operator" },
) {
  return sessionPost(server, input.directory, input.sessionID, "responder", { responder: input.responder })
}

export function switchMode(
  server: ServerConnection.HttpBase,
  input: { directory: string; sessionID: string; permissionMode: "plan" | "ask" | "surgical" | "bypass" | "yolo" },
) {
  return sessionPost(server, input.directory, input.sessionID, "mode", { permissionMode: input.permissionMode })
}

export interface SessionStrictOverride {
  enabled?: boolean
  attempts?: number
  wallMinutes?: number
}

export function switchStrict(
  server: ServerConnection.HttpBase,
  input: { directory: string; sessionID: string; strict: SessionStrictOverride | null },
) {
  return sessionPost(server, input.directory, input.sessionID, "strict", { strict: input.strict })
}

export type SessionFeatureName = SessionFeature.Name

export function switchFeature(
  server: ServerConnection.HttpBase,
  input: { directory: string; sessionID: string; feature: SessionFeatureName; enabled: boolean | null },
) {
  return sessionPost(server, input.directory, input.sessionID, "feature", {
    feature: input.feature,
    enabled: input.enabled,
  })
}

export type SessionModeName = "interactive" | "goal-oriented"

export function switchType(
  server: ServerConnection.HttpBase,
  input: { directory: string; sessionID: string; type: SessionModeName },
) {
  return sessionPost(server, input.directory, input.sessionID, "type", { type: input.type })
}

export type AdhocRecipe = { name: string; description: string; manual: string; enabled?: boolean }

export function adhocList(server: ServerConnection.HttpBase, input: { directory: string; sessionID: string }) {
  return call<AdhocRecipe[]>(server, "GET", `adhoc/session/${encodeURIComponent(input.sessionID)}`, input.directory)
}

export function adhocDiscard(
  server: ServerConnection.HttpBase,
  input: { directory: string; sessionID: string; name: string },
) {
  return call<{ removed: boolean }>(
    server,
    "DELETE",
    `adhoc/session/${encodeURIComponent(input.sessionID)}/${encodeURIComponent(input.name)}`,
    input.directory,
  )
}

export function adhocPromote(
  server: ServerConnection.HttpBase,
  input: { directory: string; sessionID: string; name: string },
) {
  return call<{ promoted: string }>(
    server,
    "POST",
    `adhoc/session/${encodeURIComponent(input.sessionID)}/${encodeURIComponent(input.name)}/promote`,
    input.directory,
  )
}
