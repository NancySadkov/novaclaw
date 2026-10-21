export type StopLedgerAction =
  | "abort"
  /** The click fell through to the form submit (button did not read working). */
  | "submit-path"
  /** `handleSubmit` itself stopped on an empty composer while working. */
  | "submit-abort"
  /** `handleSubmit` queued a follow-up while working. */
  | "submit-send"

export interface StopLedgerEntry {
  readonly at: number
  readonly sessionID: string | undefined
  readonly shown: "spinner" | "stop" | "play" | "send"
  readonly working: boolean
  readonly blank: boolean
  readonly resuming: boolean
  readonly action: StopLedgerAction
}

const LIMIT = 50
const entries: StopLedgerEntry[] = []

export function pushStopLedger(entry: Omit<StopLedgerEntry, "at">): StopLedgerEntry {
  const full = { ...entry, at: Date.now() }
  entries.push(full)
  while (entries.length > LIMIT) entries.shift()
  try {
    const scope = globalThis as unknown as { __novaStopLedger?: StopLedgerEntry[] }
    scope.__novaStopLedger = entries.slice()
  } catch {
    /* a ledger that cannot publish still kept its ring */
  }
  try {
    console.debug(
      `[stop-ledger] ${entry.action} shown=${entry.shown} working=${entry.working} ` +
        `blank=${entry.blank} resuming=${entry.resuming} session=${entry.sessionID ?? "none"}`,
    )
  } catch {
    /* logging must never break the composer */
  }
  return full
}

export function readStopLedger(): readonly StopLedgerEntry[] {
  return entries.slice()
}

export function clearStopLedger(): void {
  entries.length = 0
}
