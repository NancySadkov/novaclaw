export * as MessengerSensing from "./sensing"

const sensing = new Set<string>()

export const record = (agent: string, senses: boolean): void => {
  if (senses) sensing.add(agent)
  else sensing.delete(agent)
}

export const senses = (agent: string): boolean => sensing.has(agent)
