export * as SummaryText from "./summary-text"

const WRAPPERS = [
  /^\s*<template>\s*([\s\S]*?)\s*<\/template>\s*$/i,
  /^\s*<previous-summary>\s*([\s\S]*?)\s*<\/previous-summary>\s*$/i,
] as const

export const unwrap = (text: string): string => {
  const trimmed = text.trim()
  for (const wrapper of WRAPPERS) {
    const match = wrapper.exec(trimmed)
    if (match !== null) return match[1]!.trim()
  }
  return trimmed
}
