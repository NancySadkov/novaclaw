export * as ConfigProviderConnection from "./provider-connection"

import { Schema } from "effect"
import { ConfigAnnotation } from "@novaclaw/schema/config-annotation"
import { PREFILL_TIMEOUT_MS } from "@novaclaw/schema/provider-timeouts"

export const DEFAULT_STALL_TIMEOUT_MS = 800_000

const StallTimeout = Schema.Int.check(Schema.isBetween({ minimum: 30_000, maximum: 1_800_000 }))

export const DEFAULT_ATTEMPT_TIMEOUT_MS = 600_000

const AttemptTimeout = Schema.Int.check(Schema.isBetween({ minimum: 60_000, maximum: 7_200_000 }))

export const DEFAULT_PREFILL_TIMEOUT_MS = PREFILL_TIMEOUT_MS

const PrefillTimeout = Schema.Int.check(Schema.isBetween({ minimum: 10_000, maximum: 1_800_000 }))

export const DEFAULT_CAPABILITY_PROBE_TIMEOUT_MS = 120_000

const CapabilityProbeTimeout = Schema.Int.check(Schema.isBetween({ minimum: 10_000, maximum: 900_000 }))

export const DEFAULT_DISCOVERY_TIMEOUT_MS = 5_000

const DiscoveryTimeout = Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 120_000 }))

export const DEFAULT_COMPLETION_TIMEOUT_MS = 45_000

const CompletionTimeout = Schema.Int.check(Schema.isBetween({ minimum: 5_000, maximum: 900_000 }))

export const DEFAULT_CAPABILITY_PROBE_MAX_TOKENS = 512

const CapabilityProbeTokens = Schema.Int.check(Schema.isBetween({ minimum: 128, maximum: 8_192 }))

export class Info extends Schema.Class<Info>("ConfigV2.ProviderConnection")({
  stall_timeout_ms: ConfigAnnotation.withDefault(
    StallTimeout.pipe(Schema.optional).annotate({
      description:
        "Maximum time to wait without any streamed provider event before NovaClaw stops the attempt (default 800000 ms; 30000-1800000)",
    }),
    { value: DEFAULT_STALL_TIMEOUT_MS, source: "config/provider-connection.ts DEFAULT_STALL_TIMEOUT_MS" },
  ),
  attempt_timeout_ms: ConfigAnnotation.withDefault(
    AttemptTimeout.pipe(Schema.optional).annotate({
      description:
        "Maximum wall-clock time one provider attempt may keep streaming before NovaClaw stops it and routes around the model (default 600000 ms; 60000-7200000). Raise it for a model whose healthy turns legitimately run longer.",
    }),
    { value: DEFAULT_ATTEMPT_TIMEOUT_MS, source: "config/provider-connection.ts DEFAULT_ATTEMPT_TIMEOUT_MS" },
  ),
  prefill_timeout_ms: ConfigAnnotation.withDefault(
    PrefillTimeout.pipe(Schema.optional).annotate({
      description:
        "Maximum time an attempt may spend before its FIRST streamed event — prompt processing, or the queue in front of it — before NovaClaw treats the connection as lost and switches to a substitute model (default 600000 ms; 10000-1800000). Prompt processing that a working prefix cache does not make fast is a broken endpoint, not work.",
    }),
    { value: DEFAULT_PREFILL_TIMEOUT_MS, source: "config/provider-connection.ts DEFAULT_PREFILL_TIMEOUT_MS" },
  ),
  discovery_timeout_ms: ConfigAnnotation.withDefault(
    DiscoveryTimeout.pipe(Schema.optional).annotate({
      description: "Maximum time an endpoint has to list its models during a probe (default 5000 ms; 1000-120000).",
    }),
    { value: DEFAULT_DISCOVERY_TIMEOUT_MS, source: "config/provider-connection.ts DEFAULT_DISCOVERY_TIMEOUT_MS" },
  ),
  completion_timeout_ms: ConfigAnnotation.withDefault(
    CompletionTimeout.pipe(Schema.optional).annotate({
      description:
        "Maximum time a probe waits for the endpoint to generate its first token (default 45000 ms; " +
        "5000-900000). Raise it for a large local model that has to load before it can answer.",
    }),
    { value: DEFAULT_COMPLETION_TIMEOUT_MS, source: "config/provider-connection.ts DEFAULT_COMPLETION_TIMEOUT_MS" },
  ),
  capability_probe_timeout_ms: ConfigAnnotation.withDefault(
    CapabilityProbeTimeout.pipe(Schema.optional).annotate({
      description:
        "Maximum time one capability-probe rung may take before NovaClaw records it as unmeasured " +
        "(default 120000 ms; 10000-900000). Raise it for a slow local model that supports tools but " +
        "answers slowly.",
    }),
    {
      value: DEFAULT_CAPABILITY_PROBE_TIMEOUT_MS,
      source: "config/provider-connection.ts DEFAULT_CAPABILITY_PROBE_TIMEOUT_MS",
    },
  ),
  capability_probe_max_tokens: ConfigAnnotation.withDefault(
    CapabilityProbeTokens.pipe(Schema.optional).annotate({
      description:
        "Completion budget given to each capability-probe rung (default 512 tokens; 128-8192). Raise " +
        "it for a reasoning model that thinks past the budget before answering.",
    }),
    {
      value: DEFAULT_CAPABILITY_PROBE_MAX_TOKENS,
      source: "config/provider-connection.ts DEFAULT_CAPABILITY_PROBE_MAX_TOKENS",
    },
  ),
}) {}

export function stallTimeoutMs(info: Info | undefined): number {
  return info?.stall_timeout_ms ?? DEFAULT_STALL_TIMEOUT_MS
}

export function attemptTimeoutMs(info: Info | undefined): number {
  return info?.attempt_timeout_ms ?? DEFAULT_ATTEMPT_TIMEOUT_MS
}

export function prefillTimeoutMs(info: Info | undefined): number {
  return info?.prefill_timeout_ms ?? DEFAULT_PREFILL_TIMEOUT_MS
}

export function discoveryTimeoutMs(info: Info | undefined): number {
  return info?.discovery_timeout_ms ?? DEFAULT_DISCOVERY_TIMEOUT_MS
}

export function completionTimeoutMs(info: Info | undefined): number {
  return info?.completion_timeout_ms ?? DEFAULT_COMPLETION_TIMEOUT_MS
}

export function capabilityProbeTimeoutMs(info: Info | undefined): number {
  return info?.capability_probe_timeout_ms ?? DEFAULT_CAPABILITY_PROBE_TIMEOUT_MS
}

export function capabilityProbeMaxTokens(info: Info | undefined): number {
  return info?.capability_probe_max_tokens ?? DEFAULT_CAPABILITY_PROBE_MAX_TOKENS
}
