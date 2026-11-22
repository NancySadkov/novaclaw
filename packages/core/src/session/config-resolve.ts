
import { Effect } from "effect"

export type RootType = SessionType | "unknown"

const UNREADABLE_CHAIN_ROOT_TYPE: SessionType = "goal-oriented"

export const narrowRootType = (rootType: RootType): SessionType =>
  rootType === "unknown" ? UNREADABLE_CHAIN_ROOT_TYPE : rootType

export const attendedRoot = (rootType: RootType): boolean => {
  const known = narrowRootType(rootType)
  return known === "interactive" || known === "sub-agent"
}

export interface ModelRef {
  readonly providerID: string
  readonly id: string
  readonly variant?: string
}

export type SessionType = "interactive" | "sub-agent" | "goal-oriented"

export type Responder = "nova" | "operator"

export interface StrictOverride {
  readonly enabled?: boolean
  readonly verification?: boolean
  readonly recovery?: boolean
  readonly editingAids?: boolean
  readonly budgetSteering?: boolean
  readonly attempts?: number
  readonly wallMinutes?: number
  readonly executionTokens?: number
  readonly reasoningTokens?: number
}

export interface SessionConfig {
  readonly model?: ModelRef
  readonly agent?: string
  readonly device?: string
  readonly controlBinding?: string
  readonly type?: SessionType
  readonly priority?: number
  readonly responder?: Responder
  readonly quality?: boolean
  readonly affective?: boolean
  readonly thinkingBudget?: boolean
  readonly surgicalEdits?: boolean
  readonly safeMode?: boolean
  readonly contextBudget?: boolean
  readonly shortChat?: boolean
  readonly strict?: StrictOverride
}


export interface EffectiveConfig {
  readonly model?: ModelRef
  readonly agent?: string
  readonly device?: string
  readonly controlBinding?: string
  readonly type: SessionType
  readonly priority: number
  readonly responder: Responder
  readonly quality?: boolean
  readonly affective?: boolean
  readonly affectiveDetail?: {
    readonly temperature?: number
    readonly extended?: boolean
  }
  readonly thinkingBudget?: boolean
  readonly surgicalEdits?: boolean
  readonly safeMode?: boolean
  readonly contextBudget?: boolean
  readonly shortChat?: boolean
  readonly reasoningBudget?: number | "unlimited"
  readonly maxToolTimeoutMs?: number
  readonly schedulerSliceMinutes?: number
  readonly noSubstitute?: boolean
  readonly tools?: Record<string, boolean>
  readonly adhocTools?: ReadonlyArray<{
    readonly name: string
    readonly description: string
    readonly manual?: string
    readonly enabled?: boolean
  }>
  readonly strict?: StrictOverride
}

export function resolveConfig(defaults: EffectiveConfig, chain: readonly SessionConfig[]): EffectiveConfig {
  const overrides: Record<string, unknown> = {}
  chain.forEach((layer) => {
    for (const key of SESSION_CONFIG_FIELD_KEYS) {
      const value = layer[key]
      if (value === undefined) continue
      overrides[key] = value
    }
  })
  return { ...defaults, ...(overrides as Partial<EffectiveConfig>) }
}


export interface SessionLike {
  readonly id: string
  readonly parentID?: string
  readonly metadata?: Record<string, unknown>
  readonly model?: ModelRef
  readonly agent?: string
  readonly device?: string
  readonly controlBinding?: string
  readonly type?: SessionType
  readonly priority?: number
  readonly responder?: Responder
  readonly strict?: StrictOverride
  readonly quality?: boolean
  readonly affective?: boolean
  readonly thinkingBudget?: boolean
  readonly surgicalEdits?: boolean
  readonly safeMode?: boolean
  readonly contextBudget?: boolean
  readonly shortChat?: boolean
}

type SessionLikeCarriesEveryConfigField = keyof SessionConfig extends keyof SessionLike
  ? true
  : ["SessionLike is missing", Exclude<keyof SessionConfig, keyof SessionLike>]
const _sessionLikeCarriesEveryConfigField: SessionLikeCarriesEveryConfigField = true
void _sessionLikeCarriesEveryConfigField

export const sessionToConfig = (session: SessionLike): SessionConfig => {
  const config: Record<string, unknown> = {}
  for (const key of SESSION_CONFIG_FIELD_KEYS) {
    if (!isRowCarried(key)) continue
    config[key] = session[key as keyof SessionLike]
  }
  return config as SessionConfig
}

export const sessionConfigChain = <E, R>(
  sessionID: string,
  getSession: (id: string) => Effect.Effect<SessionLike | undefined, E, R>,
): Effect.Effect<SessionConfig[], E, R> =>
  Effect.gen(function* () {
    const chain: SessionConfig[] = []
    const seen = new Set<string>()
    let id: string | undefined = sessionID
    while (id !== undefined && !seen.has(id)) {
      seen.add(id)
      const session: SessionLike | undefined = yield* getSession(id)
      if (!session) break
      chain.unshift(sessionToConfig(session))
      id = session.parentID
    }
    return chain
  })

export const agentOf = (chain: readonly SessionConfig[]): string | undefined => {
  for (let index = chain.length - 1; index >= 0; index--) {
    const declared = chain[index]?.agent
    if (declared !== undefined && declared !== null && String(declared).trim() !== "") return String(declared)
  }
  return undefined
}

export const ownerAgentOf = (chain: readonly SessionConfig[]): string | undefined => {
  for (const layer of chain) {
    const declared = layer.agent
    if (declared !== undefined && declared !== null && String(declared).trim() !== "") return String(declared)
  }
  return undefined
}

export const resolveSessionConfig = <E, R>(
  defaults: EffectiveConfig,
  sessionID: string,
  getSession: (id: string) => Effect.Effect<SessionLike | undefined, E, R>,
): Effect.Effect<EffectiveConfig, E, R> =>
  sessionConfigChain(sessionID, getSession).pipe(Effect.map((chain) => resolveConfig(defaults, chain)))


export interface SessionConfigField {
  readonly column: string | undefined
  readonly fallback: SessionConfigFallback
}

export type SessionConfigFallback =
  | { readonly kind: "base"; readonly value: unknown }
  | { readonly kind: "stance"; readonly value: boolean }
  | { readonly kind: "instance"; readonly block: string }
  | { readonly kind: "officer"; readonly block: string }
  | { readonly kind: "derived"; readonly by: string }

export const SESSION_CONFIG_FIELDS = {
  model: { column: "model", fallback: { kind: "derived", by: "the model catalog" } },
  agent: { column: "agent", fallback: { kind: "derived", by: "the agent registry" } },
  device: { column: "device", fallback: { kind: "derived", by: "the resolved model's endpoint" } },
  controlBinding: { column: "control_binding", fallback: { kind: "instance", block: "computer" } },
  type: { column: "type", fallback: { kind: "base", value: "interactive" } },
  priority: { column: "priority", fallback: { kind: "base", value: 0 } },
  responder: { column: "responder", fallback: { kind: "base", value: "nova" } },
  quality: { column: "quality", fallback: { kind: "officer", block: "quality" } },
  affective: {
    column: "affective",
    fallback: { kind: "stance", value: false },
  },
  thinkingBudget: { column: "thinking_budget", fallback: { kind: "stance", value: true } },
  surgicalEdits: { column: "surgical_edits", fallback: { kind: "stance", value: false } },
  safeMode: { column: "safe_mode", fallback: { kind: "stance", value: false } },
  contextBudget: { column: "context_budget", fallback: { kind: "officer", block: "context" } },
  shortChat: { column: "short_chat", fallback: { kind: "stance", value: false } },
  strict: {
    column: "strict",
    fallback: { kind: "stance", value: false },
  },
} as const satisfies Readonly<Record<keyof SessionConfig, SessionConfigField>>

export const stanceOf = (key: keyof SessionConfig, value: boolean | undefined): boolean => {
  if (value !== undefined) return value
  const fallback = SESSION_CONFIG_FIELDS[key].fallback
  if (fallback.kind !== "stance")
    throw new Error(
      `${String(key)} has a ${fallback.kind} fallback; its reader must consult that source, not a literal`,
    )
  return fallback.value
}

export const EFFECTIVE_CONFIG_DEFAULTS: EffectiveConfig = {
  type: SESSION_CONFIG_FIELDS.type.fallback.value,
  priority: SESSION_CONFIG_FIELDS.priority.fallback.value,
  responder: SESSION_CONFIG_FIELDS.responder.fallback.value,
}

export const SESSION_CONFIG_FIELD_KEYS: readonly (keyof SessionConfig)[] = Object.keys(
  SESSION_CONFIG_FIELDS,
) as (keyof SessionConfig)[]

export const isRowCarried = (key: keyof SessionConfig): boolean => SESSION_CONFIG_FIELDS[key].column !== undefined

export const SESSION_CONFIG_FORK_FIELDS: readonly (keyof SessionConfig)[] =
  SESSION_CONFIG_FIELD_KEYS.filter(isRowCarried)

export type SessionConfigColumn = NonNullable<(typeof SESSION_CONFIG_FIELDS)[keyof SessionConfig]["column"]>

export const forkOverrides = (chain: readonly SessionConfig[]): SessionConfig => {
  const resolved = resolveConfig(EFFECTIVE_CONFIG_DEFAULTS, chain)
  const overrides: Record<string, unknown> = {}
  for (const key of SESSION_CONFIG_FORK_FIELDS) {
    if (!chain.some((layer) => layer[key] !== undefined)) continue
    overrides[key] = resolved[key]
  }
  return overrides as SessionConfig
}

export const forkSessionConfig = <E, R>(
  sessionID: string,
  getSession: (id: string) => Effect.Effect<SessionLike | undefined, E, R>,
): Effect.Effect<SessionConfig, E, R> => sessionConfigChain(sessionID, getSession).pipe(Effect.map(forkOverrides))

export const rootAttendance = <E, R>(
  sessionID: string,
  getSession: (id: string) => Effect.Effect<SessionLike | undefined, E, R>,
): Effect.Effect<RootType, E, R> =>
  Effect.gen(function* () {
    const seen = new Set<string>()
    let id: string | undefined = sessionID
    let root: SessionLike | undefined
    while (id !== undefined && !seen.has(id)) {
      seen.add(id)
      const session: SessionLike | undefined = yield* getSession(id)
      if (!session) {
        if (root === undefined) return EFFECTIVE_CONFIG_DEFAULTS.type
        return "unknown" as const
      }
      root = session
      if (session.parentID !== undefined && seen.has(session.parentID)) return "unknown" as const
      id = session.parentID
    }
    return root?.type ?? EFFECTIVE_CONFIG_DEFAULTS.type
  })

export const rootSessionType = <E, R>(
  sessionID: string,
  getSession: (id: string) => Effect.Effect<SessionLike | undefined, E, R>,
): Effect.Effect<SessionType, E, R> => rootAttendance(sessionID, getSession).pipe(Effect.map(narrowRootType))
