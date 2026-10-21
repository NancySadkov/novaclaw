import Store from "electron-store"
import electron from "electron"

import { SETTINGS_STORE } from "./store-keys"

const cache = new Map<string, Store>()

const STORE_NAMES = [
  /^novaclaw\.settings$/,
  /^novaclaw\.global\.dat$/,
  /^default\.dat$/,
  /^novaclaw\.(?:workspace|draft)\.[A-Za-z0-9._-]{1,12}\.[0-9a-z]+\.dat$/,
]

export function isStoreName(name: unknown): name is string {
  return typeof name === "string" && STORE_NAMES.some((pattern) => pattern.test(name))
}

export function getStore(name = SETTINGS_STORE) {
  if (!isStoreName(name)) throw new Error(`Refused store name: ${JSON.stringify(name)}`)
  const cached = cache.get(name)
  if (cached) return cached
  const next = new Store({
    name,
    cwd: electron.app.getPath("userData"),
    fileExtension: "",
    accessPropertiesByDotNotation: false,
  })
  cache.set(name, next)
  return next
}
