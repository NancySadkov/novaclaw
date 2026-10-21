import type { SessionV2Info as Session } from "@novaclaw/sdk/v2/client"
import { SessionFeature } from "@novaclaw/schema/session-feature"
import { Schema } from "effect"

const isSessionFeature = Schema.is(SessionFeature.Name)


type Envelope = { type: string; properties?: unknown }

export type ControlPatch = { sessionID: string; patch: Record<string, unknown> }

export function controlPatch(event: Envelope): ControlPatch | undefined {
  const props = (event.properties ?? {}) as Record<string, unknown>
  const sessionID = typeof props.sessionID === "string" ? props.sessionID : undefined
  if (!sessionID) return undefined
  switch (event.type) {
    case "session.next.agent.switched":
      return { sessionID, patch: { agent: props.agent } }
    case "session.next.model.switched": {
      const model = props.model as { id: string; providerID: string; variant?: string } | undefined
      return { sessionID, patch: { model } }
    }
    case "session.next.responder.switched":
      return { sessionID, patch: { responder: props.responder } }
    case "session.next.mode.switched":
      return { sessionID, patch: { permissionMode: props.permissionMode } }
    case "session.next.strict.switched":
      return { sessionID, patch: { strict: props.strict ?? undefined } }
    case "session.next.feature.switched": {
      const feature = props.feature
      if (!isSessionFeature(feature)) return undefined
      return { sessionID, patch: { [feature]: props.enabled ?? undefined } }
    }
    case "session.next.type.switched":
      return { sessionID, patch: { type: props.sessionType } }
    case "session.next.revert.staged":
      return { sessionID, patch: { revert: props.revert } }
    case "session.next.revert.cleared":
      return { sessionID, patch: { revert: undefined } }
    case "session.next.provider-attempt.started":
      return { sessionID, patch: { providerRecovery: props.recovery } }
    case "session.next.provider-attempt.settled":
    case "session.next.provider-attempt.abandoned":
      return { sessionID, patch: { providerRecovery: undefined } }
    case "session.next.moved": {
      const location = props.location as { directory?: string } | undefined
      if (!location?.directory) return undefined
      return { sessionID, patch: { location, subpath: props.subdirectory ?? undefined } }
    }
    default:
      return undefined
  }
}

export function applyControlPatch(draft: Session, patch: Record<string, unknown>) {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete (draft as Record<string, unknown>)[key]
    else (draft as Record<string, unknown>)[key] = value
  }
}
