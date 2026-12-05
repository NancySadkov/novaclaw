import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { usePlatform } from "@/context/platform"
import { useServer } from "@/context/server"
import { saveFile } from "@/utils/save-file"
import * as Link from "./link"

const MAX_PICK_BYTES = 20 * 1024 * 1024

const CAPABILITY_TEXT: Record<Link.Capability, { title: string; detail: string }> = {
  shell: { title: "Run commands", detail: "Its agents can run commands in this computer's shell, as you." },
  files: { title: "Files", detail: "Its agents can list, read and write files on this computer." },
  upload: { title: "Ask you for files", detail: "Its agents can ask you to pick a file to send. Nothing leaves unless you pick it." },
  download: { title: "Hand you files", detail: "Its agents can offer you a file, which arrives as an ordinary download." },
  desktop: {
    title: "Use the screen",
    detail: "Its agents can list this computer's windows, see them and type or click into them. A covered window may flash to the front for a moment.",
  },
}

const ACTION_VERB: Record<string, string> = {
  run: "is running",
  ls: "is listing",
  read: "is reading",
  write: "is writing",
  pick: "asks for a file",
  save: "sends a file",
  desktop: "is using the screen",
}

const hashKey = async (text: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 32)
}

const browserFamily = () => {
  const agent = navigator.userAgent
  const os = /iPhone|iPad/.test(agent) ? "iPhone" : /Android/.test(agent) ? "Android" : /Mac/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /Linux/.test(agent) ? "Linux" : "this device"
  const name = /Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "Browser"
  return { os, name }
}

const toBase64 = async (file: File) => {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ""
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}

const offerDownload = (name: string, data: string) => {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  saveFile(name, bytes)
}

interface PickRequest {
  readonly id: string
  readonly agent: string
  readonly reason: string
  readonly resolve: (answer: Link.Answer) => void
}

export function DeviceLinkLayer() {
  const platform = usePlatform()
  const server = useServer()
  const [identity, setIdentity] = createSignal<(Link.Identity & { localServer: boolean; enabled: boolean }) | undefined>()
  const [state, setState] = createSignal<Link.State>({ status: "off", enabled: [], disclose: false, activity: [] })
  const [picks, setPicks] = createSignal<readonly PickRequest[]>([])
  const [open, setOpen] = createSignal(false)
  const [dismissed, setDismissed] = createSignal(false)
  const [now, setNow] = createSignal(Date.now())
  const clock = setInterval(() => setNow(Date.now()), 1_000)
  onCleanup(() => clearInterval(clock))

  void (async () => {
    if (platform.device) return setIdentity(await platform.device.identity())
    const family = browserFamily()
    setIdentity({
      key: "browser:" + (await hashKey(`${family.name}\n${family.os}\n${navigator.userAgent}`)),
      label: `${family.name} on ${family.os}`,
      platform: "browser",
      capabilities: ["upload", "download"],
      enabled: true,
      localServer: false,
    })
  })()

  const target = createMemo(() => {
    const me = identity()
    const connection = server.current
    if (me === undefined || !me.enabled || connection === undefined) return undefined
    if (me.localServer && server.isHome()) return undefined
    return { url: connection.http.url, username: connection.http.username, password: connection.http.password }
  })

  const browserExecute: Link.Executor = (call, signal) => {
    if (call.capability === "download") {
      if (typeof call.args.data !== "string") return Promise.resolve({ ok: false, error: "save carried no file." })
      const name = String(call.args.name ?? "file")
      offerDownload(name, call.args.data)
      return Promise.resolve({ ok: true, output: `Offered ${name} to the person as a download.` })
    }
    if (call.capability === "upload")
      return new Promise((resolve) => {
        const request: PickRequest = {
          id: call.id,
          agent: call.agent,
          reason: String(call.args.reason ?? "An agent asks you for a file."),
          resolve: (answer) => {
            setPicks((list) => list.filter((entry) => entry.id !== call.id))
            resolve(answer)
          },
        }
        signal.addEventListener("abort", () => request.resolve({ ok: false, error: "cancelled" }), { once: true })
        setPicks((list) => [...list, request])
      })
    return Promise.resolve({ ok: false, error: `A browser cannot do ${call.capability}.` })
  }

  const execute: Link.Executor = (call, signal) => {
    const device = platform.device
    if (device !== undefined && (call.capability === "shell" || call.capability === "files" || call.capability === "desktop")) {
      signal.addEventListener("abort", () => void device.cancel(call.id), { once: true })
      return device.execute(call)
    }
    return browserExecute(call, signal)
  }

  createEffect(() => {
    const server = target()
    const me = identity()
    if (server === undefined || me === undefined) return
    const link = Link.start({
      server,
      identity: { key: me.key, label: me.label, platform: me.platform, capabilities: me.capabilities },
      execute,
      onState: setState,
      ...(platform.fetch === undefined ? {} : { fetch: platform.fetch }),
    })
    onCleanup(() => {
      link.stop()
      for (const pick of picks()) pick.resolve({ ok: false, error: "The client disconnected." })
    })
  })

  const patch = async (change: { disabled?: Link.Capability[]; disclosed?: boolean }) => {
    const server = target()
    const deviceID = state().deviceID
    if (server === undefined || deviceID === undefined) return
    await (platform.fetch ?? fetch)(new URL(`/api/device/${deviceID}`, server.url), {
      method: "PATCH",
      headers: { "content-type": "application/json", ...Link.authHeader(server) },
      body: JSON.stringify(change),
    }).catch(() => undefined)
    if (change.disclosed === true) setDismissed(true)
  }

  const offered = () => identity()?.capabilities ?? []
  const disabled = () => offered().filter((capability) => !state().enabled.includes(capability))
  const toggle = (capability: Link.Capability, on: boolean) =>
    void patch({ disabled: on ? disabled().filter((entry) => entry !== capability) : [...disabled(), capability] })

  const live = createMemo(() => state().activity.filter((entry) => entry.endedAt === undefined || now() - entry.endedAt < 4_000))
  const connected = () => state().status === "connected" && target() !== undefined
  const serverName = () => server.name

  const Switches = () => (
    <div class="flex flex-col gap-2">
      <For each={offered()}>
        {(capability) => (
          <label class="flex items-start justify-between gap-3">
            <span class="flex flex-col">
              <span class="text-12-medium text-v2-text-text-base">{CAPABILITY_TEXT[capability].title}</span>
              <span class="text-12-regular text-v2-text-text-muted">{CAPABILITY_TEXT[capability].detail}</span>
            </span>
            <Switch
              checked={state().enabled.includes(capability)}
              onChange={(checked) => toggle(capability, checked)}
              aria-label={CAPABILITY_TEXT[capability].title}
            />
          </label>
        )}
      </For>
    </div>
  )

  return (
    <Show when={connected()}>
      <div data-slot="device-link"
        class="fixed top-[10px] right-3 z-100 flex flex-col-reverse items-end gap-2 max-w-[min(360px,calc(100vw-24px))]">
        <For each={picks()}>
          {(pick) => (
            <div data-slot="device-link-pick" class="w-full flex flex-col gap-2 p-3 rounded-lg bg-v2-background-bg-layer-02 shadow-lg border border-v2-border-border-base">
              <span class="text-12-medium text-v2-text-text-base">{pick.agent} on {serverName()} asks for a file</span>
              <span class="text-12-regular text-v2-text-text-base">{pick.reason}</span>
              <div class="flex gap-2 justify-end">
                <ButtonV2 variant="ghost" size="small" onClick={() => pick.resolve({ ok: false, error: "The person declined to send a file." })}>
                  Decline
                </ButtonV2>
                <label class="cursor-pointer">
                  <input
                    type="file"
                    class="hidden"
                    onChange={async (event) => {
                      const file = event.currentTarget.files?.[0]
                      if (file === undefined) return
                      if (file.size > MAX_PICK_BYTES)
                        return pick.resolve({ ok: false, error: `The picked file is larger than ${MAX_PICK_BYTES / 1024 / 1024} MB.` })
                      pick.resolve({ ok: true, output: "", name: file.name, data: await toBase64(file) })
                    }}
                  />
                  <span class="inline-flex items-center px-3 py-1 rounded-md text-12-medium bg-v2-background-bg-layer-03 text-v2-text-text-base border border-v2-border-border-base">
                    Pick a file
                  </span>
                </label>
              </div>
            </div>
          )}
        </For>

        <Show when={state().disclose && !dismissed()}>
          <div data-slot="device-link-disclosure" role="dialog" aria-label="This device is lent" class="w-full flex flex-col gap-3 p-4 rounded-lg bg-v2-background-bg-layer-02 shadow-lg border border-v2-border-border-base">
            <span class="text-14-medium text-v2-text-text-base">{serverName()} can now use this {identity()?.platform === "browser" ? "browser" : "computer"}</span>
            <span class="text-12-regular text-v2-text-text-base">
              You connected to a server on another box. Its agents can work on this device while you stay connected. Turn off
              anything you don't want. You'll see a badge here whenever they use it. Disconnect and it all stops.
            </span>
            <Switches />
            <div class="flex gap-2 justify-end">
              <ButtonV2 variant="ghost" size="small" onClick={() => void patch({ disabled: [...offered()], disclosed: true })}>
                Turn all off
              </ButtonV2>
              <ButtonV2 variant="gold" size="small" onClick={() => void patch({ disclosed: true })}>
                OK
              </ButtonV2>
            </div>
          </div>
        </Show>

        <Show when={open() && !(state().disclose && !dismissed())}>
          <div data-slot="device-link-panel" class="w-full flex flex-col gap-3 p-3 rounded-lg bg-v2-background-bg-layer-02 shadow-lg border border-v2-border-border-base">
            <span class="text-12-medium text-v2-text-text-base">Lent to {serverName()}</span>
            <Switches />
            <Show when={state().activity.length > 0}>
              <div class="flex flex-col gap-1 max-h-40 overflow-y-auto">
                <For each={state().activity}>
                  {(entry) => (
                    <span class="text-11-regular text-v2-text-text-muted truncate">
                      {new Date(entry.startedAt).toLocaleTimeString()} · {entry.agent} · {entry.action} {entry.what}
                      {entry.ok === false ? " · refused" : ""}
                    </span>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>

        <button
          type="button"
          data-slot="device-link-badge"
          data-active={live().length > 0 ? "" : undefined}
          class="flex items-center gap-2 px-3 py-1 rounded-full text-12-regular border shadow-md bg-v2-background-bg-layer-02"
          classList={{
            "border-v2-border-border-base text-v2-text-text-muted": live().length === 0,
            "border-[var(--accent-gold,#d4af37)] text-v2-text-text-base animate-pulse": live().length > 0,
          }}
          onClick={() => setOpen((value) => !value)}
          title="What the connected server's agents can do on this device"
        >
          <span aria-hidden="true">◉</span>
          <Show when={live()[0]} fallback={<span>{state().enabled.length === 0 ? "Device lending off" : "Lending this device"}</span>}>
            {(entry) => (
              <span class="truncate max-w-64">
                {entry().agent} {ACTION_VERB[entry().action] ?? "is using"} {entry().what}
              </span>
            )}
          </Show>
        </button>
      </div>
    </Show>
  )
}
