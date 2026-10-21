
export interface MemWatch {
  readonly finished: Promise<void>
  readonly peakMb: number | undefined
  readonly settle: () => void
}

export function watchMemoryKill(input: {
  sample: () => number | undefined
  capMb: number
  onBreach: (peakMb: number) => void
  sleepMs: (ms: number) => Promise<void>
  intervalMs: number
}): MemWatch {
  let settled = false
  let peak: number | undefined
  let resolveFinished: () => void = () => {}
  const finished = new Promise<void>((resolve) => {
    resolveFinished = resolve
  })
  void (async () => {
    try {
      for (;;) {
        await input.sleepMs(input.intervalMs)
        if (settled) return
        const tree = input.sample()
        if (tree !== undefined && tree >= input.capMb) {
          peak = tree
          settled = true
          input.onBreach(tree)
          return
        }
      }
    } catch {
      // A watch that dies noisily is worse than no watch: the unit would run uncapped AND red.
      // The sampler never throws by contract, and the sleep is the harness's own — but if either
      // ever does, the unit runs on bare, exactly as it did before this file existed.
    } finally {
      resolveFinished()
    }
  })()
  return {
    finished,
    get peakMb() {
      return peak
    },
    settle: () => {
      settled = true
    },
  }
}
