
export type RecoveryAction = "move-aside" | "open-folder" | "export-logs" | "quit"

export type RecoveryChoice = {
  readonly label: string
  readonly action: RecoveryAction
}

export function recoveryChoices(databasePath: string | undefined): readonly RecoveryChoice[] {
  const choices: RecoveryChoice[] = []
  if (databasePath !== undefined) choices.push({ label: "Move database aside and restart", action: "move-aside" })
  if (databasePath !== undefined) choices.push({ label: "Open containing folder", action: "open-folder" })
  choices.push({ label: "Export logs", action: "export-logs" })
  choices.push({ label: "Quit", action: "quit" })
  return choices
}

export function movedAsidePath(databasePath: string, isoTimestamp: string): string {
  const stamp = isoTimestamp.replace(/[:.]/g, "-")
  return `${databasePath}.unusable-${stamp}`
}

export function movedAsideNotice(target: string): string {
  return `The unreadable database was renamed to ${target}. Nothing was deleted — NovaClaw will start with a new one.`
}
