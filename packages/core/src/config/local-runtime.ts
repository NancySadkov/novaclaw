export * as ConfigLocalRuntime from "./local-runtime"


export interface Candidate {
  readonly id: string
  readonly label: string
  readonly usually: string
  readonly port: number
  readonly baseURL: string
}

export const CANDIDATES: readonly Candidate[] = [
  { id: "lmstudio", label: "LM Studio", usually: "LM Studio", port: 1234, baseURL: "http://localhost:1234/v1" },
  { id: "vllm", label: "vLLM", usually: "vLLM", port: 8000, baseURL: "http://localhost:8000/v1" },
  {
    id: "llamacpp",
    label: "llama.cpp",
    usually: "llama.cpp (llama-server)",
    port: 8080,
    baseURL: "http://localhost:8080/v1",
  },
]

export interface ProbeLike {
  readonly status: "ok" | "unreachable" | "auth" | "model-missing" | "no-url" | "error"
  readonly models?: readonly string[] | undefined
  readonly limits?: Readonly<Record<string, { readonly context?: number; readonly output?: number }>> | undefined
  readonly detail?: string | undefined
  readonly latencyMs?: number | undefined
}

export type Outcome =
  | {
      readonly kind: "found"
      readonly candidate: Candidate
      readonly models: readonly string[]
      readonly limits?: Readonly<Record<string, { readonly context?: number; readonly output?: number }>>
      readonly latencyMs?: number
    }
  /** Something is listening and demands credentials (401/403). Adoptable, but the user needs a key. */
  | { readonly kind: "needs-key"; readonly candidate: Candidate; readonly detail?: string }
  /**
   * Something answered, but not with a model list — a 200 of HTML, a JSON API that is not a model
   * server, or a model server with nothing loaded. We cannot tell those apart from the outside and
   * must not pretend to: this is NEVER offered as a found runtime.
   */
  | { readonly kind: "unidentified"; readonly candidate: Candidate; readonly detail?: string }
  /** Nothing is listening (connection refused / timed out / an HTTP error). */
  | { readonly kind: "absent"; readonly candidate: Candidate; readonly detail?: string }
  /** The probe itself could not be performed. NOT "nothing found" — we learned nothing. */
  | { readonly kind: "unknown"; readonly candidate: Candidate; readonly detail?: string }
  /** Refused before any socket was opened: the URL is not loopback. */
  | { readonly kind: "not-loopback"; readonly candidate: Candidate; readonly detail: string }

export const ADOPTABLE: readonly Outcome["kind"][] = ["found", "needs-key"]

const CONCLUSIVE: readonly Outcome["kind"][] = ["found", "needs-key", "unidentified", "absent"]

export function isLoopbackURL(url: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
  } catch {
    return false
  }
  return host === "localhost" || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

export function classify(candidate: Candidate, probe: ProbeLike): Outcome {
  if (!isLoopbackURL(candidate.baseURL))
    return { kind: "not-loopback", candidate, detail: `${candidate.baseURL} is not a loopback address` }
  if (probe.status === "auth") return { kind: "needs-key", candidate, detail: probe.detail }
  if (probe.status === "ok" || probe.status === "model-missing") {
    const models = (probe.models ?? []).filter((id) => typeof id === "string" && id.length > 0)
    if (models.length > 0)
      return {
        kind: "found",
        candidate,
        models,
        ...(probe.limits === undefined ? {} : { limits: probe.limits }),
        ...(probe.latencyMs === undefined ? {} : { latencyMs: probe.latencyMs }),
      }
    return {
      kind: "unidentified",
      candidate,
      detail: probe.detail ?? "answered, but listed no models — not necessarily a model server",
    }
  }
  return { kind: "absent", candidate, detail: probe.detail }
}

export function classifyFailure(candidate: Candidate, error: unknown): Outcome {
  const detail = error instanceof Error ? error.message : String(error)
  return { kind: "unknown", candidate, detail: detail.slice(0, 200) }
}

export interface SweepResult {
  readonly outcomes: readonly Outcome[]
  readonly adoptable: readonly Outcome[]
  readonly answered: number
  readonly ran: boolean
}

export interface SweepInput {
  readonly probe: (candidate: Candidate) => Promise<ProbeLike>
  readonly candidates?: readonly Candidate[]
}

export async function sweep(input: SweepInput): Promise<SweepResult> {
  const candidates = input.candidates ?? CANDIDATES
  const outcomes = await Promise.all(
    candidates.map(async (candidate): Promise<Outcome> => {
      if (!isLoopbackURL(candidate.baseURL))
        return { kind: "not-loopback", candidate, detail: `${candidate.baseURL} is not a loopback address` }
      try {
        return classify(candidate, await input.probe(candidate))
      } catch (error) {
        return classifyFailure(candidate, error)
      }
    }),
  )
  const rank = (outcome: Outcome) => (outcome.kind === "found" ? 0 : 1)
  const adoptable = outcomes.filter((outcome) => ADOPTABLE.includes(outcome.kind)).sort((a, b) => rank(a) - rank(b))
  const answered = outcomes.filter((outcome) => CONCLUSIVE.includes(outcome.kind)).length
  return { outcomes, adoptable, answered, ran: answered > 0 }
}

export function sameEndpoint(a: string, b: string): boolean {
  const norm = (url: string) => url.trim().toLowerCase().replace(/\/+$/, "")
  return norm(a) === norm(b)
}

export function excludeConfigured(outcomes: readonly Outcome[], configuredURLs: readonly string[]): readonly Outcome[] {
  return outcomes.filter((outcome) => !configuredURLs.some((url) => sameEndpoint(url, outcome.candidate.baseURL)))
}

export function uniqueProviderID(base: string, taken: readonly string[]): string {
  if (!taken.includes(base)) return base
  for (let n = 2; n < 100; n++) {
    const candidate = `${base}-${n}`
    if (!taken.includes(candidate)) return candidate
  }
  return `${base}-${Date.now()}`
}
