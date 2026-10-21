export * as CalloutPolicy from "./callout-policy"

export interface Policy {
  readonly mode: "blocking" | "async"
  readonly timeoutMs: number
  readonly retries: number
  readonly retryDelayMs: number
  readonly failureMode: "fail_open" | "fail_closed"
  readonly maxConcurrency: number | "unbounded"
  readonly queueLimit: number | "unbounded"
}

export const DEFAULT_FAILURE_MODE = "fail_closed" as const

const MAX_TIMER_MS = 2_147_483_647
const finite = (value: number | undefined, fallback: number, minimum: number) =>
  value === undefined || !Number.isFinite(value)
    ? fallback
    : Math.max(minimum, Math.min(MAX_TIMER_MS, Math.floor(value)))

const define = <const T extends Policy>(policy: T): T => Object.freeze(policy)

export const mcpTool = (timeoutMs = 30_000) =>
  define({
    mode: "blocking",
    timeoutMs: finite(timeoutMs, 30_000, 1),
    retries: 0,
    retryDelayMs: 0,
    failureMode: DEFAULT_FAILURE_MODE,
    maxConcurrency: "unbounded",
    queueLimit: 0,
  })

export const webfetch = (timeoutMs = 30_000) =>
  define({
    mode: "blocking",
    timeoutMs: finite(timeoutMs, 30_000, 1),
    retries: 0,
    retryDelayMs: 0,
    failureMode: DEFAULT_FAILURE_MODE,
    maxConcurrency: 1,
    queueLimit: "unbounded",
  })

export const websearch = (timeoutMs = 8_000, engineCount = 2) =>
  define({
    mode: "blocking",
    timeoutMs: finite(timeoutMs, 8_000, 1),
    retries: 0,
    retryDelayMs: 0,
    failureMode: "fail_open",
    maxConcurrency: finite(engineCount, 2, 1),
    queueLimit: "unbounded",
  })

export const qualityGate = (timeoutMs = 60_000) =>
  define({
    mode: "blocking",
    timeoutMs: finite(timeoutMs, 60_000, 1),
    retries: 0,
    retryDelayMs: 0,
    failureMode: DEFAULT_FAILURE_MODE,
    maxConcurrency: 1,
    queueLimit: 0,
  })

export const summarizer = define({
  mode: "blocking",
  timeoutMs: 30_000,
  retries: 0,
  retryDelayMs: 0,
  failureMode: "fail_open",
  maxConcurrency: 1,
  queueLimit: 0,
})

export const AUDIT = {
  mcp_tool: mcpTool(),
  webfetch: webfetch(),
  websearch: websearch(),
  quality_gate: qualityGate(),
  summarizer,
} satisfies Readonly<Record<string, Policy>>
