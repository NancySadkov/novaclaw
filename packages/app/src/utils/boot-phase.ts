
export type RendererBootPhase = "renderer-interactive" | "shell-ready" | "client-connected" | "first-chat-token"

type Reporter = (phase: RendererBootPhase) => void

let reporter: Reporter | undefined

export function setBootPhaseReporter(next: Reporter | undefined) {
  reporter = next
}

export function reportBootPhase(phase: RendererBootPhase) {
  if (!reporter) return
  try {
    reporter(phase)
  } catch {
    /* a missing mark is reported as missing; a thrown one would be a defect we caused */
  }
}
