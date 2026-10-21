export * as SessionTitle from "./title"


const DEFAULT_TITLE_REGEX = /^(New session|Child session)( in .+?)?( - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)?$/

export function isDefault(title: string): boolean {
  return DEFAULT_TITLE_REGEX.test(title)
}

export function forked(title: string): string {
  const match = title.match(/^(.+) \(fork #(\d+)\)$/)
  if (match) return `${match[1]} (fork #${parseInt(match[2], 10) + 1})`
  return `${title} (fork #1)`
}
