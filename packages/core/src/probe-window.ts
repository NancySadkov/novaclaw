export * as ProbeWindow from "./probe-window"

const cache = new Map<string, number>()

const key = (providerID: string, modelID: string) => `${providerID}/${modelID}`

export const remember = (providerID: string, modelID: string, window: number) => {
  cache.set(key(providerID, modelID), window)
}

export const get = (providerID: string, modelID: string): number | undefined => cache.get(key(providerID, modelID))

export const clear = () => cache.clear()
