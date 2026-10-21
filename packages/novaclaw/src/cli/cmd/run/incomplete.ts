export type IncompleteReason = "disposed" | "stream-ended"

export const incompleteMessage = (reason: IncompleteReason): string =>
  reason === "disposed"
    ? "the server disposed this instance before the turn finished — the run did not complete. " +
      "A config change (from any client, including another window) disposes running instances."
    : "lost the event stream before the turn finished — the run did not complete"
