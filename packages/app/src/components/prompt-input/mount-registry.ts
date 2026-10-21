
type Schedule = (check: () => void) => void

export function createComposerMountRegistry(input?: { warn?: (message: string) => void; schedule?: Schedule }) {
  const warn = input?.warn ?? ((message: string) => console.warn(message))
  const schedule = input?.schedule ?? ((check) => void setTimeout(check, 120))
  const counts = new Map<string, number>()

  return {
    register(key: string) {
      const next = (counts.get(key) ?? 0) + 1
      counts.set(key, next)
      if (next > 1)
        schedule(() => {
          const live = counts.get(key) ?? 0
          if (live > 1)
            warn(
              `[composer] ${live} PromptInput instances live for "${key}" — session views must mount through the router only (ui-arch P3)`,
            )
        })
      let released = false
      return () => {
        if (released) return
        released = true
        const current = counts.get(key) ?? 0
        if (current <= 1) counts.delete(key)
        else counts.set(key, current - 1)
      }
    },
    count(key: string) {
      return counts.get(key) ?? 0
    },
    snapshot() {
      return Object.fromEntries(counts)
    },
  }
}

export const composerMounts = createComposerMountRegistry()

declare global {
  interface Window {
    __novaComposerMounts?: () => Record<string, number>
  }
}

if (typeof window !== "undefined") window.__novaComposerMounts = () => composerMounts.snapshot()
