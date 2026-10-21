import type { SessionMessageAssistant } from "@novaclaw/sdk/v2"
import { endpointOf, sessionErrorDisplay } from "@novaclaw/core/session/session-error"
import type { AssistantFragment, TranscriptRow } from "./tool-runs"

export type FaultRun = {
  readonly kind: "faults"
  readonly key: string
  readonly fragments: readonly AssistantFragment[]
}

export type FaultFoldRow = TranscriptRow | FaultRun

const OUTAGE_TAGS: ReadonlySet<string> = new Set([
  "Transport",
  "ProviderInternal",
  "RateLimit",
  "UnknownProvider",
  "InvalidProviderOutput",
])

function faultSignature(message: SessionMessageAssistant): string | undefined {
  const error = message.error
  if (error === undefined) return undefined
  if (sessionErrorDisplay(error).kind !== "fault") return undefined
  const tag = typeof error._tag === "string" && error._tag.length > 0 ? error._tag : ""
  const raw = typeof error.message === "string" ? error.message : ""
  if (OUTAGE_TAGS.has(tag)) return "outage"
  return `${tag}|${endpointOf(raw) ?? ""}`
}

function faultFragment(row: TranscriptRow): { fragment: AssistantFragment; signature: string } | undefined {
  if (row.kind !== "assistant") return undefined
  const { fragment } = row
  if (!fragment.chrome || fragment.content.length > 0) return undefined
  const signature = faultSignature(fragment.message)
  return signature === undefined ? undefined : { fragment, signature }
}

export function foldFaultRuns(rows: readonly TranscriptRow[]): readonly FaultFoldRow[] {
  const out: FaultFoldRow[] = []
  let run: { signature: string; fragments: AssistantFragment[] } | undefined
  const flush = () => {
    if (run === undefined) return
    const { fragments } = run
    const first = fragments[0]!
    out.push(
      fragments.length > 1
        ? { kind: "faults", key: `f:${first.message.id}`, fragments }
        : { kind: "assistant", key: first.key, fragment: first },
    )
    run = undefined
  }
  for (const row of rows) {
    const found = faultFragment(row)
    if (found === undefined) {
      flush()
      out.push(row)
      continue
    }
    if (run !== undefined && run.signature === found.signature) {
      run.fragments.push(found.fragment)
      continue
    }
    flush()
    run = { signature: found.signature, fragments: [found.fragment] }
  }
  flush()
  return out
}
