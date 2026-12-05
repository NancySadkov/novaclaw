import { createEffect } from "solid-js"
import { useGlobal } from "@/context/global"
import { usePlatform } from "@/context/platform"
import { useServer } from "@/context/server"

export function AccountNameReport() {
  const platform = usePlatform()
  const server = useServer()
  const global = useGlobal()
  createEffect(() => {
    const connection = server.current
    const lookup = platform.accountName
    if (lookup === undefined || connection === undefined || !server.isHome()) return
    void (async () => {
      const identity = await platform.device?.identity()
      if (identity?.localServer !== true) return
      const name = await lookup()
      if (name === undefined) return
      await global.ensureServerCtx(connection).sdk.client.v2.operator.set({ accountName: name })
    })().catch(() => undefined)
  })
  return null
}
