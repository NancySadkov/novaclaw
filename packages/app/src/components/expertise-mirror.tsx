import type { Config } from "@novaclaw/sdk/v2/client"
import { createEffect } from "solid-js"
import type { Component } from "solid-js"
import { useSettings } from "@/context/settings"
import { useGlobal } from "@/context/global"
import { useServer } from "@/context/server"

export const ExpertiseMirror: Component = () => {
  const settings = useSettings()
  const global = useGlobal()
  const server = useServer()

  createEffect(() => {
    const level = settings.general.expertiseLevel()
    const conn = server.current
    if (!conn) return
    const sync = global.ensureServerCtx(conn).sync
    if (!sync.data.ready) return
    if ((sync.data.config as { expertise?: string }).expertise === level) return
    void sync.updateConfig({ expertise: level } as Config).catch(() => {})
  })

  return null
}
