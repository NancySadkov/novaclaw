import { describe, expect, test } from "bun:test"
import { harnessWaitLabel } from "./session-harness-wait"

const attempt = (phase: "drain" | "waiting" | "provider" | "tool" | "maintenance", toolName?: string) => ({
  state: "busy",
  phase,
  toolName,
  toolState: "dispatched" as const,
})

describe("durable harness wait taxonomy", () => {
  test("unknown harness work does not manufacture a chat message", () => {
    expect(harnessWaitLabel(undefined)).toBeUndefined()
    expect(harnessWaitLabel(attempt("drain"))).toBeUndefined()
  })

  test("a queued seat is named as the queue it is, not as the model", () => {
    expect(harnessWaitLabel(attempt("waiting"))).toBe("Waiting for a free slot on the model…")
    expect(harnessWaitLabel(attempt("waiting"))).not.toBe("Waiting for the model…")
  })

  test("names model, shell, file, thread, maintenance, and reconciliation waits", () => {
    expect(harnessWaitLabel(attempt("provider"))).toBe("Waiting for the model…")
    expect(harnessWaitLabel(attempt("tool", "bash"))).toBe("Waiting for a shell command…")
    expect(harnessWaitLabel(attempt("tool", "read"))).toBe("Waiting for file access…")
    expect(harnessWaitLabel(attempt("tool", "colleague"))).toBe("Syncing with another thread…")
    expect(harnessWaitLabel(attempt("maintenance"))).toBe("Waiting for maintenance…")
    expect(harnessWaitLabel(attempt("drain"), { transcriptReconciliation: true })).toBe("Syncing the transcript…")
  })

  test("preserves an unknown tool's logged name rather than flattening it", () => {
    expect(harnessWaitLabel(attempt("tool", "community"))).toBe("Waiting for community…")
    expect(harnessWaitLabel({ ...attempt("tool", "websearch"), toolSideEffect: "read" })).toBe("Waiting for websearch…")
  })

  test("a recovered attempt with no live worker reads as queued, not as recovering forever", () => {
    const now = 1_000_000
    const recovering = { state: "recovering", phase: "drain" as const, heartbeatAt: now - 1_000 }
    expect(harnessWaitLabel(recovering, { now })).toBe("Recovering the agent…")
    expect(harnessWaitLabel({ ...recovering, heartbeatAt: now - 31_000 }, { now })).toBe("Waiting for a worker…")

    const starting = { state: "starting", phase: "drain" as const, heartbeatAt: now - 31_000 }
    expect(harnessWaitLabel(starting, { now })).toBe("Waiting for a worker…")

    expect(harnessWaitLabel({ state: "settled", phase: "drain", heartbeatAt: now - 600_000 }, { now })).toBeUndefined()
    expect(harnessWaitLabel({ state: "failed", phase: "drain", heartbeatAt: now - 600_000 }, { now })).toBeUndefined()
  })
})
