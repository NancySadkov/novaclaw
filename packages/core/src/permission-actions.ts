export * as PermissionActions from "./permission-actions"


const READ = ["read", "explore"] as const

const MUTATE = ["edit", "write", "create", "trash"] as const

const EXECUTE = ["bash", "js", "computer"] as const

const EXTERNAL = ["external_directory_read", "external_directory_write"] as const

const NETWORK = ["webfetch", "websearch"] as const

const SESSION = ["todowrite", "resource_status"] as const


const CAPABILITY = ["recipe", "revert", "provision", "define_tool", "register-app"] as const

const DELEGATION = ["colleague", "coordination"] as const

const SOCIAL = [
  "community_ask",
  "community_say",
  "messenger.connect",
  "messenger.initiate",
  "messenger.moderate",
  "messenger.send",
] as const

const LEGACY = ["plan_enter", "plan_exit"] as const

export const GROUPS = {
  read: READ,
  mutate: MUTATE,
  execute: EXECUTE,
  external: EXTERNAL,
  network: NETWORK,
  session: SESSION,
  capability: CAPABILITY,
  delegation: DELEGATION,
  social: SOCIAL,
  legacy: LEGACY,
} as const

export type Group = keyof typeof GROUPS

export const groupOf = (action: string): Group | undefined =>
  (Object.keys(GROUPS) as Group[]).find((group) => (GROUPS[group] as readonly string[]).includes(action))

export type Action = (typeof GROUPS)[keyof typeof GROUPS][number]

export const ALL: readonly string[] = Object.values(GROUPS)
  .flatMap((group) => [...group])
  .sort()
