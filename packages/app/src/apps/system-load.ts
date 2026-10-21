import { createMemo, onCleanup, onMount } from "solid-js"
import { createSettledResource } from "@/utils/settled-resource"
import { useGlobal } from "@/context/global"
import { useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { instancePressure } from "@/utils/resource-api"
import { formatTokensPerSecond } from "@/utils/token-rate"
import type { HeroStat } from "./registry"

export interface ThreadActivity {
  readonly running: number
  readonly tps: number
}

export function threadActivity(
  ids: readonly string[],
  working: (sessionID: string) => boolean,
  rate: (sessionID: string) => number | undefined,
): ThreadActivity {
  let running = 0
  let tps = 0
  for (const id of ids) {
    if (working(id)) running += 1
    tps += rate(id) ?? 0
  }
  return { running, tps }
}

export function useThreadActivity(): () => ThreadActivity {
  const serverSync = useServerSync()
  return createMemo(() => {
    const session = serverSync().session
    return threadActivity(
      Object.keys(session.data.info),
      (id) => session.data.session_working(id),
      (id) => session.data.session_live(id)?.tps,
    )
  })
}

export interface MemoryLoad {
  readonly fraction: number
  readonly strained: boolean
}

export interface SystemLoad extends ThreadActivity {
  readonly memory: MemoryLoad | undefined
}

export const MEMORY_POLL_MS = 10_000

export function useSystemLoad(): () => SystemLoad {
  const activity = useThreadActivity()
  const server = useServer()
  const global = useGlobal()
  const connection = createMemo(() => server.current ?? global.servers.list()[0])
  const [usage, actions] = createSettledResource(
    connection,
    (value, { signal }): ReturnType<typeof instancePressure> => instancePressure(value.http, signal),
  )

  let timer: ReturnType<typeof setInterval> | undefined
  const stop = () => {
    if (timer === undefined) return
    clearInterval(timer)
    timer = undefined
  }
  const start = () => {
    if (timer !== undefined) return
    timer = setInterval(() => void actions.refetch(), MEMORY_POLL_MS)
  }
  const onVisibility = () => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      stop()
      return
    }
    void actions.refetch()
    start()
  }
  onMount(() => {
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility)
    if (typeof document === "undefined" || document.visibilityState === "visible") start()
  })
  onCleanup(() => {
    stop()
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility)
  })

  return createMemo<SystemLoad>(() => {
    const report = usage()
    const memory = report?.memory
    return {
      ...activity(),
      memory:
        report && memory?.known && memory.limitBytes > 0
          ? {
              fraction: memory.usedBytes / memory.limitBytes,
              strained: report.memoryLevel === "warning" || report.memoryLevel === "floor",
            }
          : undefined,
    }
  })
}

const UNKNOWN = "—"

type StatKey = "home.app.contacts.stat.running" | "home.app.contacts.stat.throughput" | "home.app.contacts.stat.memory"

export function systemLoadStats(load: SystemLoad, t: (key: StatKey) => string): readonly HeroStat[] {
  const idle = load.running === 0
  return [
    {
      id: "running",
      value: String(load.running),
      label: t("home.app.contacts.stat.running"),
      tone: idle ? "idle" : undefined,
    },
    {
      id: "throughput",
      value: formatTokensPerSecond(load.tps) ?? UNKNOWN,
      label: t("home.app.contacts.stat.throughput"),
      tone: load.tps > 0 ? undefined : "idle",
    },
    {
      id: "memory",
      value: load.memory ? `${Math.round(load.memory.fraction * 100)}%` : UNKNOWN,
      label: t("home.app.contacts.stat.memory"),
      tone: load.memory?.strained ? "warn" : undefined,
    },
  ]
}
