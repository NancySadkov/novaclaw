type ModelKey = { providerID: string; modelID: string; variant?: string }

export type SessionModelSeed = { sessionID: string; agent: string; model: ModelKey }

type Local = {
  session: {
    reset(): void
    restore(msg: SessionModelSeed): void
  }
}

export const resetSessionModel = (local: Local) => {
  local.session.reset()
}

export const syncSessionModel = (local: Local, seed: SessionModelSeed) => {
  local.session.restore(seed)
}
