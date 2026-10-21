
export type PermissionEffect = "allow" | "ask" | "deny"

export interface PermissionRule {
  action?: string
  resource?: string
  effect?: PermissionEffect
}

export const COMPUTER_ACTION = "computer"

export const effectOf = (rules: readonly PermissionRule[]): PermissionEffect =>
  rules.find((rule) => rule.action === COMPUTER_ACTION)?.effect ?? "ask"

export const withEffect = (rules: readonly PermissionRule[], effect: PermissionEffect): PermissionRule[] => [
  { action: COMPUTER_ACTION, resource: "*", effect },
  ...rules.filter((rule) => rule.action !== COMPUTER_ACTION),
]

export const showsUnsetWarning = (input: { readonly isWindows: boolean; readonly display: string | undefined }): boolean =>
  !input.isWindows && (input.display ?? "").trim() === ""
