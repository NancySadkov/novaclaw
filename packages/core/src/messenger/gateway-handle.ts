export * as MessengerGatewayHandle from "./gateway-handle"

import type { Interface } from "./gateway"


let current: Interface | undefined

export const set = (gateway: Interface): void => {
  current = gateway
}

export const clear = (gateway: Interface): void => {
  if (current === gateway) current = undefined
}

export const get = (): Interface | undefined => current
