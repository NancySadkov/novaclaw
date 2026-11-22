export * as OfficerCap from "./officer-cap"

import { AgentV2 } from "../agent"

export const DEFAULT_MAX_OFFICERS = 8

export const count = (roster: ReadonlyArray<AgentV2.Info>): number =>
  roster.filter((agent) => AgentV2.isOfficer(agent)).length

export const atCapacity = (input: { readonly roster: ReadonlyArray<AgentV2.Info>; readonly max: number }): boolean =>
  count(input.roster) >= input.max

export const refusal = (input: { readonly count: number; readonly max: number }): string =>
  `Cannot hire: the instance already has ${input.count} officers and its maximum is ${input.max}. ` +
  `Retire an officer that is no longer needed first — one whose project is finished or overstaffed, ` +
  `never an officer reporting directly to the instance operator — or ask the operator to raise the roster ` +
  `maximum in Contacts. Do not retry hire until an officer is retired.`
