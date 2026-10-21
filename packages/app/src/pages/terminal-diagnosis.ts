export function terminalDiagnosis(input: {
  headline: string
  server: string
  detail: string
  ptyID?: string
  shell?: string
  cwd?: string
  version?: string
}): string {
  const rows: [string, string | undefined][] = [
    ["Instance", input.server],
    ["Folder", input.cwd],
    ["Shell", input.shell],
    ["Terminal", input.ptyID],
    ["Version", input.version],
    ["Detail", input.detail],
  ]
  const present = rows.filter((row): row is [string, string] => !!row[1])
  const width = Math.max(...present.map(([label]) => label.length))
  return [
    `NovaClaw terminal — ${input.headline}`,
    ...present.map(([label, value]) => `${label.padEnd(width)}  ${value}`),
  ].join("\n")
}
