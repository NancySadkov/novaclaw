
import type { FileContent } from "@novaclaw/sdk/v2"

let base = ""

export const setInstanceBase = (url: string | undefined): void => {
  base = (url ?? "").trim().replace(/\/+$/, "")
}

export type InstanceFileReader = (directory: string, name: string) => Promise<FileContent | undefined>

let reader: InstanceFileReader | undefined

export const setInstanceFileReader = (read: InstanceFileReader | undefined): void => {
  reader = read
}

export const instanceFileReader = (): InstanceFileReader | undefined => reader

export type InstanceTicketMinter = (directory: string, name: string) => Promise<string | undefined>

let minter: InstanceTicketMinter | undefined

export const setInstanceTicketMinter = (mint: InstanceTicketMinter | undefined): void => {
  minter = mint
}

export const instanceTicketMinter = (): InstanceTicketMinter | undefined => minter

let mediaNote = ""

export const setInstanceMediaNote = (text: string): void => {
  mediaNote = text
}

export const instanceMediaNote = (): string => mediaNote

export const instanceBase = (): string => base
