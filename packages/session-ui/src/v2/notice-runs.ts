import type { SessionMessageSynthetic } from "@novaclaw/sdk/v2"
import { isFelt, isNotice, isOutage } from "@novaclaw/core/session/notice"
import { isSteerText } from "@novaclaw/core/session/steer-provenance"
import type { TranscriptRow } from "./tool-runs"
import type { FaultFoldRow } from "./fault-runs"

export type NoticeRun = {
  readonly kind: "notices"
  readonly key: string
  readonly messages: readonly SessionMessageSynthetic[]
}

export type NoticeFoldRow = FaultFoldRow | NoticeRun

function noticeSignature(message: SessionMessageSynthetic): string | undefined {
  if (message.repair !== undefined) return undefined
  if (isNotice(message.id) || isOutage(message.id) || isFelt(message.id)) return undefined
  if (isSteerText(message.text)) return undefined
  return message.text
}

function noticeCandidate(row: FaultFoldRow): { message: SessionMessageSynthetic; signature: string } | undefined {
  if (row.kind !== "message") return undefined
  const { message } = row
  if (message.type !== "synthetic") return undefined
  const signature = noticeSignature(message)
  return signature === undefined ? undefined : { message, signature }
}

export function foldNoticeRuns(rows: readonly FaultFoldRow[]): readonly NoticeFoldRow[] {
  const out: NoticeFoldRow[] = []
  let run: { signature: string; messages: SessionMessageSynthetic[] } | undefined
  const flush = () => {
    if (run === undefined) return
    const { messages } = run
    const first = messages[0]!
    out.push(
      messages.length > 1
        ? { kind: "notices", key: `n:${first.id}`, messages }
        : { kind: "message", key: first.id, message: first },
    )
    run = undefined
  }
  for (const row of rows) {
    const found = noticeCandidate(row)
    if (found === undefined) {
      flush()
      out.push(row)
      continue
    }
    if (run !== undefined && run.signature === found.signature) {
      run.messages.push(found.message)
      continue
    }
    flush()
    run = { signature: found.signature, messages: [found.message] }
  }
  flush()
  return out
}
