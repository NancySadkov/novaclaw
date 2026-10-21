import type { SessionMessageUser } from "@novaclaw/sdk/v2/client"
import type { ImageAttachmentPart, Prompt } from "@/context/prompt"

export function promptFromUserMessage(
  message: SessionMessageUser,
  opts?: { directory?: string; attachmentName?: string },
): Prompt {
  const text = message.text ?? ""
  const attachmentName = opts?.attachmentName ?? "attachment"

  const result: Prompt = [{ type: "text", content: text, start: 0, end: text.length }]

  const images: ImageAttachmentPart[] = []
  let imageIndex = 0
  for (const file of message.files ?? []) {
    if (file.uri.startsWith("data:")) {
      images.push({
        type: "image",
        id: `${message.id}:image:${imageIndex++}`,
        filename: file.name ?? attachmentName,
        mime: file.mime,
        dataUrl: file.uri,
      })
    }
  }

  if (images.length === 0) return result
  return [...result, ...images]
}
