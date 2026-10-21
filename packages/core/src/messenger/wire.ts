export * as MessengerWire from "./wire"


const NUL = String.fromCharCode(0)
const BREAK_TEST = new RegExp(`[\r\n${NUL}]`)
const BREAK_ALL = new RegExp(`[\r\n${NUL}]+`, "g")

export const breaksLine = (value: string): boolean => BREAK_TEST.test(value)

export const flatten = (value: string, replacement = " "): string => value.replace(BREAK_ALL, replacement)

export const lines = (text: string): string[] => text.split(/\r\n|\r|\n/)

export const quote = (value: string): string => JSON.stringify(value)
