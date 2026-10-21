
import {
  EFFECTIVE_CONFIG_DEFAULTS,
  resolveConfig,
  SESSION_CONFIG_FIELD_KEYS,
  SESSION_CONFIG_FIELDS,
  sessionConfigChain,
  type EffectiveConfig,
  type SessionConfig,
  type SessionConfigMerge,
  type SessionLike,
} from "@novaclaw/core/session/config-resolve"
import { Effect } from "effect"


export interface FieldResolution<ID extends string = string> {
  readonly value?: unknown
  readonly merge: SessionConfigMerge
  readonly origin?: ID
  readonly declaredBy: readonly ID[]
  readonly source?: DefaultSource
}

export type DefaultSource =
  | { readonly kind: "instance" }
  /** A colleague's own standing choice — its model, posture, Strict or permission mode. */
  | { readonly kind: "agent"; readonly agentID: string }

export interface DefaultsLayer {
  readonly defaults: EffectiveConfig
  readonly agent?: AgentLayer
}

export interface AgentLayer {
  readonly id: string
  readonly applied: readonly string[]
}

export interface ProjectLayer {
  readonly root: string
  readonly file: string
  readonly applied: readonly string[]
  readonly refused: readonly string[]
}

export interface ResolvedConfigView<ID extends string = string> {
  readonly sessionID: ID
  readonly chain: readonly ID[]
  readonly defaults: Record<string, unknown>
  readonly resolved: Record<string, unknown>
  readonly fields: Record<string, FieldResolution<ID>>
  readonly project?: ProjectLayer
}

const projectFields = (config: EffectiveConfig): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const key of SESSION_CONFIG_FIELD_KEYS) {
    const value = config[key]
    if (value !== undefined) out[key] = value
  }
  return out
}

export const resolvedConfigView = <ID extends string>(
  sessionID: ID,
  layerIDs: readonly ID[],
  chain: readonly SessionConfig[],
  layer: DefaultsLayer = { defaults: EFFECTIVE_CONFIG_DEFAULTS },
): ResolvedConfigView<ID> => {
  const base = layer.defaults
  const prefixes: EffectiveConfig[] = []
  for (let i = 0; i <= chain.length; i++) prefixes.push(resolveConfig(base, chain.slice(0, i)))
  const resolved = prefixes[chain.length]!

  const fields: Record<string, FieldResolution<ID>> = {}
  for (const key of SESSION_CONFIG_FIELD_KEYS) {
    let originIndex: number | undefined
    for (let i = 1; i <= chain.length; i++) {
      if (!Object.is(prefixes[i]![key], prefixes[i - 1]![key])) originIndex = i - 1
    }
    const declaredBy: ID[] = []
    chain.forEach((entry, index) => {
      if (entry[key] !== undefined) declaredBy.push(layerIDs[index]!)
    })
    const source: DefaultSource | undefined =
      originIndex !== undefined || resolved[key] === undefined
        ? undefined
        : layer.agent?.applied.includes(key)
          ? { kind: "agent", agentID: layer.agent.id }
          : { kind: "instance" }
    fields[key] = {
      ...(resolved[key] === undefined ? {} : { value: resolved[key] }),
      merge: SESSION_CONFIG_FIELDS[key].merge,
      ...(originIndex === undefined ? {} : { origin: layerIDs[originIndex]! }),
      declaredBy,
      ...(source === undefined ? {} : { source }),
    }
  }

  return {
    sessionID,
    chain: layerIDs,
    defaults: projectFields(base),
    resolved: projectFields(resolved),
    fields,
  }
}

export const resolveConfigView = <ID extends string, E, R>(
  sessionID: ID,
  getSession: (id: ID) => Effect.Effect<SessionLike | undefined, E, R>,
  layer: DefaultsLayer = { defaults: EFFECTIVE_CONFIG_DEFAULTS },
): Effect.Effect<ResolvedConfigView<ID>, E, R> =>
  Effect.gen(function* () {
    const visited: ID[] = []
    const chain = yield* sessionConfigChain(sessionID, (id) =>
      getSession(id as ID).pipe(
        Effect.map((session) => {
          if (session) visited.push(session.id as ID)
          return session
        }),
      ),
    )
    const layerIDs = [...visited].reverse()
    if (layerIDs.length !== chain.length) {
      return yield* Effect.die(
        new Error(
          `sessionConfigChain visited ${layerIDs.length} sessions but produced ${chain.length} layers — the provenance alignment in session-config.ts no longer holds`,
        ),
      )
    }
    return resolvedConfigView(sessionID, layerIDs, chain, layer)
  })
