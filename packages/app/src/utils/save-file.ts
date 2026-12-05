export const PLAIN_TEXT = "text/plain;charset=utf-8"
export const JSON_FILE = "application/json"

export function saveFile(filename: string, content: Blob | BlobPart, type = ""): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  anchor.style.display = "none"
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
