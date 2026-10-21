import type { ShellStatus } from "@/utils/fs-api"
import type { BashPlan, ConfinementReason, Enclosure, JailPostureWire } from "@novaclaw/core/agent-jail"


export type ShellStatusWithJail = ShellStatus & {
  readonly jail?: ReportedPosture
  readonly enclosure?: Enclosure
}

export type ReportedPosture = Omit<JailPostureWire, "bash"> & { readonly bash?: BashPlan }

export const BACKENDED_PLATFORMS: readonly string[] = ["linux"]

export type ConfinementState =
  | { readonly kind: ConfinementReason; readonly jail: ReportedPosture; readonly platform: string }
  /** The instance is older than this screen: it has a backend-capable platform and did not say. */
  | { readonly kind: "unreported"; readonly platform: string }
  /** We could not reach the instance at all. Says "I do not know", never "you are unprotected". */
  | { readonly kind: "unknown" }

export function confinementState(status: ShellStatusWithJail | undefined): ConfinementState {
  if (!status) return { kind: "unknown" }
  const jail = status.jail
  if (jail) return { kind: jail.reason, jail, platform: status.platform }
  if (BACKENDED_PLATFORMS.includes(status.platform)) return { kind: "unreported", platform: status.platform }
  return { kind: "platform-unsupported", jail: UNPROBED_ON_THIS_PLATFORM, platform: status.platform }
}

export const UNPROBED_ON_THIS_PLATFORM: ReportedPosture = {
  kind: "none",
  fs: false,
  net: false,
  reason: "platform-unsupported",
}
