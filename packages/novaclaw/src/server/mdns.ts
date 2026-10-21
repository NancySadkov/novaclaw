import type { Bonjour } from "bonjour-service"

let bonjour: Bonjour | undefined
let currentPort: number | undefined
let publication = 0

export const SERVICE_TYPE = "novaclaw"

export async function publish(port: number, domain?: string, txt?: Record<string, string>) {
  const pending = ++publication
  try {
    const { Bonjour } = await import("bonjour-service")
    if (pending !== publication) return
    if (currentPort === port) return
    if (bonjour) unpublish()
    const host = domain ?? "novaclaw.local"
    const name = `novaclaw-${port}`
    bonjour = new Bonjour()
    const service = bonjour.publish({
      name,
      type: SERVICE_TYPE,
      host,
      port,
      txt: { path: "/", ...txt },
    })

    service.on("error", () => {})

    currentPort = port
  } catch {
    if (bonjour) {
      try {
        bonjour.destroy()
      } catch {}
    }
    bonjour = undefined
    currentPort = undefined
  }
}

export function unpublish() {
  publication++
  if (bonjour) {
    try {
      bonjour.unpublishAll()
      bonjour.destroy()
    } catch {}
    bonjour = undefined
    currentPort = undefined
  }
}

export interface DiscoveredInstance {
  name: string
  url: string
  instanceID?: string
  version?: string
}

function pickAddress(addresses: string[] | undefined, host: string | undefined) {
  const ipv4 = (addresses ?? []).filter((a) => a.includes(".") && !a.startsWith("169.254.") && !a.startsWith("127."))
  return ipv4[0] ?? host
}

export async function browse(timeoutMs = 2500): Promise<DiscoveredInstance[]> {
  const library = await import("bonjour-service").catch(() => undefined)
  if (!library) return []
  const { Bonjour } = library
  return new Promise((resolve) => {
    let scanner: Bonjour
    try {
      scanner = new Bonjour()
    } catch {
      resolve([])
      return
    }
    const found = new Map<string, DiscoveredInstance>()
    const finish = () => {
      try {
        browser.stop()
        scanner.destroy()
      } catch {}
      resolve([...found.values()])
    }
    const timer = setTimeout(finish, timeoutMs)
    const browser = scanner.find({ type: SERVICE_TYPE }, (service) => {
      const address = pickAddress(service.addresses, service.host)
      if (!address || !service.port) return
      const txt = (service.txt ?? {}) as Record<string, string>
      const entry: DiscoveredInstance = {
        name: service.name ?? `novaclaw-${service.port}`,
        url: `http://${address}:${service.port}`,
        instanceID: typeof txt.id === "string" && txt.id ? txt.id : undefined,
        version: typeof txt.v === "string" && txt.v ? txt.v : undefined,
      }
      found.set(entry.instanceID ?? entry.name, entry)
    })
    browser.on("error", () => {
      clearTimeout(timer)
      finish()
    })
  })
}

export * as MDNS from "./mdns"
