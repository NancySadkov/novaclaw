import { Cause } from "effect"

export type StartupNotice = {
  readonly code: string
  readonly summary: string
  readonly databasePath?: string
  readonly detail: string
}

export type SidecarHealthFailure = StartupNotice & {
  readonly kind: "timeout" | "interrupted" | "error"
}

export type SidecarStage =
  | "startup"
  /** The post-spawn `/global/health` gate, by which point credentials are already published. */
  | "health"

function isDatabaseUnusable(value: unknown): value is {
  readonly fault: { summary: string; repair: readonly string[]; detail: string; path?: string }
} {
  if (typeof value !== "object" || value === null) return false
  const tagged = value as {
    _tag?: unknown
    fault?: { summary?: unknown; repair?: unknown; detail?: unknown; path?: unknown }
  }
  if (tagged._tag !== "DatabaseUnusable") return false
  return (
    typeof tagged.fault?.summary === "string" &&
    Array.isArray(tagged.fault.repair) &&
    typeof tagged.fault.detail === "string"
  )
}

export function describeSidecarFailure(
  cause: Cause.Cause<unknown>,
  stage: SidecarStage = "startup",
): SidecarHealthFailure {
  const detail = Cause.pretty(cause)

  if (Cause.hasInterruptsOnly(cause))
    return {
      kind: "interrupted",
      code: `sidecar.${stage}.interrupted`,
      summary: "NovaClaw stopped waiting for the local server because the app is shutting down.",
      detail,
    }

  const squashed = Cause.squash(cause)
  if (isDatabaseUnusable(squashed))
    return {
      kind: "error",
      code: "sidecar.database.unusable",
      summary: squashed.fault.summary,
      detail: [...squashed.fault.repair, "", squashed.fault.detail].join("\n"),
      databasePath: typeof squashed.fault.path === "string" ? squashed.fault.path : undefined,
    }
  if (Cause.isTimeoutError(squashed))
    return {
      kind: "timeout",
      code: `sidecar.${stage}.timeout`,
      summary:
        stage === "health"
          ? "The local server did not pass its health check in time — NovaClaw will keep trying to reconnect."
          : "The local server did not finish starting in time.",
      detail,
    }

  const message = squashed instanceof Error ? squashed.message : String(squashed)
  return {
    kind: "error",
    code: `sidecar.${stage}.failed`,
    summary:
      stage === "health"
        ? `The local server stopped before it finished starting: ${message}`
        : `The local server could not be started: ${message}`,
    detail,
  }
}
