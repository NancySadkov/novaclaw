export * as ConfigTier from "./config-tier"

import type { Config } from "./config"

export const TIERS = ["operational", "consequential", "privileged"] as const
export type Tier = (typeof TIERS)[number]

export const TIER_ACTION = {
  consequential: "configure",
  privileged: "configure_privileged",
} as const satisfies Record<Exclude<Tier, "operational">, string>

export const KEY_TIERS: Readonly<Record<keyof Config.Info, Tier>> = {
  scheduler_slice_book: "operational",
  interactive_priority: "operational",
  $schema: "operational",
  attachments: "operational",
  model_order: "operational",
  officer_order: "operational",
  max_officers: "consequential",
  provider_connection: "operational",
  folder_bookmarks: "operational",
  log: "operational",
  trash: "consequential",
  storage: "consequential",
  tool_output: "operational",
  devices: "operational",
  provider_capability: "consequential",
  provider_media_limit: "operational",
  provider_repetition_floor: "operational",
  provider_session_affinity: "operational",
  provider_reasoning_effort: "operational",
  provider_unsupported_parameters: "operational",
  provider_route_profile: "operational",
  provider_recovery: "operational",

  expertise: "consequential",
  model: "consequential",
  provider_presets: "consequential",
  resource_pressure: "consequential",
  snapshots: "consequential",
  tool_routing: "consequential",
  harness_drives: "consequential",
  watcher: "consequential",

  capability_services: "privileged",
  endpoint_credentials: "privileged",
  agents: "privileged",
  commands: "privileged",
  default_agent: "privileged",
  experimental: "privileged",
  formatter: "privileged",
  instances: "privileged",
  local_model_catalog: "privileged",
  mcp: "privileged",
  models: "privileged",
  community: "privileged",
  offline: "privileged",
  permissions: "privileged",
  references: "privileged",
  server: "privileged",
  computer: "privileged",
  tool_policy: "privileged",
  user_profile: "privileged",
  username: "privileged",
  web_search: "privileged",
}

export const tierOf = (key: string): Tier => (KEY_TIERS as Record<string, Tier | undefined>)[key] ?? "privileged"

export const REDACTED = "(redacted — configure can WRITE this value, it will not read one back)"
