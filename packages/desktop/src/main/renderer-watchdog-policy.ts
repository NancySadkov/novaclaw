export type RendererRecovery =
  | { readonly kind: "wait" }
  /** Rebuild the window: it holds nothing, and this is the only thing that unwedges a renderer. */
  | { readonly kind: "reload"; readonly attempt: number }
  /** It keeps wedging. Stop, and tell the person what happened instead of looping forever. */
  | { readonly kind: "give-up"; readonly attempt: number }

export const RENDERER_GRACE_MS = 10_000

export const MAX_RENDERER_RELOADS = 2

export function rendererRecovery(input: {
  readonly unresponsiveForMs: number
  readonly reloadsSoFar: number
  readonly graceMs?: number
  readonly maxReloads?: number
}): RendererRecovery {
  const grace = input.graceMs ?? RENDERER_GRACE_MS
  const max = input.maxReloads ?? MAX_RENDERER_RELOADS
  if (input.unresponsiveForMs < grace) return { kind: "wait" }
  const attempt = input.reloadsSoFar + 1
  return input.reloadsSoFar < max ? { kind: "reload", attempt } : { kind: "give-up", attempt }
}
