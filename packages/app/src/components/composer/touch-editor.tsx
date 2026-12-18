import { Touch } from "@novaclaw/core/visceral/touch"
import { Dialog } from "@novaclaw/ui/v2/dialog-v2"
import { Icon } from "@novaclaw/ui/v2/icon"
import { InfoPopoverV2 } from "@novaclaw/ui/v2/info-popover-v2"
import { type Component, For, Show, createSignal } from "solid-js"
import { useLanguage } from "@/context/language"
import { TouchMannerButtons } from "./visceral-controls"

export interface TouchKind extends Touch.Kind {
  readonly builtin: boolean
  readonly changed: boolean
}

export interface TouchDraft {
  readonly id: string
  readonly emoji: string
  readonly image?: string
  readonly label: string
  readonly given: string
  readonly felt: string
  readonly manner: Touch.Manner
  readonly action: Touch.Action | null
  readonly userOnly: boolean
}

export const PICTURE_PX = 96

export const draftOf = (kind: TouchKind | undefined): TouchDraft =>
  kind === undefined
    ? { id: "", emoji: "✋", label: "", given: "", felt: "", manner: Touch.DEFAULT_MANNER, action: null, userOnly: false }
    : {
        id: kind.id,
        emoji: kind.emoji,
        ...(kind.image === undefined ? {} : { image: kind.image }),
        label: kind.label,
        given: kind.given,
        felt: kind.felt,
        manner: kind.manner,
        action: kind.action ?? null,
        userOnly: kind.userOnly === true,
      }

export const idFromLabel = (label: string): string =>
  label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40)

const shrink = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error("unreadable"))
    reader.onload = () => {
      const image = new Image()
      image.onerror = () => reject(new Error("not a picture"))
      image.onload = () => {
        const scale = Math.min(1, PICTURE_PX / Math.max(image.width, image.height))
        const canvas = document.createElement("canvas")
        canvas.width = Math.max(1, Math.round(image.width * scale))
        canvas.height = Math.max(1, Math.round(image.height * scale))
        canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height)
        resolve(canvas.toDataURL("image/png"))
      }
      image.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })

const FIELD = "w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1 text-[13px] text-v2-text-text-base"
const LABEL = "flex flex-col gap-1 text-[12px] text-v2-text-text-muted"

export const TouchPicture: Component<{ kind: Pick<Touch.Kind, "emoji" | "image" | "label">; px: number }> = (props) => (
  <Show
    when={props.kind.image}
    fallback={
      <span class="leading-none" style={{ "font-size": `${props.px}px` }}>
        {props.kind.emoji}
      </span>
    }
  >
    {(image) => (
      <img
        src={image()}
        alt={props.kind.label}
        class="object-contain"
        style={{ width: `${props.px + 4}px`, height: `${props.px + 4}px` }}
      />
    )}
  </Show>
)

export const TouchEditor: Component<{
  kind?: TouchKind
  onSave: (draft: TouchDraft) => Promise<string | undefined>
  onRemove?: (id: string) => Promise<void>
  onDismiss: () => void
}> = (props) => {
  const language = useLanguage()
  const [draft, setDraft] = createSignal<TouchDraft>(draftOf(props.kind))
  const [problem, setProblem] = createSignal<string>()
  const [saving, setSaving] = createSignal(false)
  const isNew = () => props.kind === undefined
  const set = <K extends keyof TouchDraft>(key: K, value: TouchDraft[K]) => setDraft((current) => ({ ...current, [key]: value }))
  const save = async () => {
    const current = draft()
    const id = isNew() ? idFromLabel(current.label) : current.id
    if (id === "") return setProblem(language.t("touch.editor.needsLabel"))
    setSaving(true)
    const refused = await props.onSave({ ...current, id }).finally(() => setSaving(false))
    if (refused !== undefined) return setProblem(refused)
    props.onDismiss()
  }
  const remove = async () => {
    if (props.kind === undefined || props.onRemove === undefined) return
    await props.onRemove(props.kind.id)
    props.onDismiss()
  }
  const preview = () => {
    const { action: _, userOnly: __, ...current } = draft()
    return Touch.sensation(language.t("touch.editor.you"), { ...current, id: current.id || "new" }, current.manner)
  }
  return (
    <Dialog size="normal">
      <div data-component="touch-editor" class="flex max-h-[85vh] flex-col bg-v2-background-bg-base text-v2-text-text-base">
        <div class="flex items-center gap-2 border-b border-v2-border-border-base px-4 py-3">
          <span class="min-w-0 flex-1 truncate text-sm font-semibold">
            {isNew() ? language.t("touch.editor.new") : language.t("touch.editor.title", { label: props.kind!.label })}
          </span>
          <InfoPopoverV2 label={language.t("touch.editor.help.label")} contentClass="max-w-[22rem]">
            <div class="flex flex-col gap-1.5 text-[12px] leading-4">
              <p>{language.t("touch.editor.help.what")}</p>
              <p>{language.t("touch.editor.help.feelings")}</p>
            </div>
          </InfoPopoverV2>
          <button
            type="button"
            data-action="touch-editor-close"
            class="rounded-md p-1 text-v2-text-text-faint hover:bg-v2-background-bg-layer-03"
            aria-label={language.t("touch.editor.cancel")}
            onClick={props.onDismiss}
          >
            <Icon name="close" />
          </button>
        </div>
        <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
          <div class="flex items-center gap-3">
            <div class="grid size-16 shrink-0 place-items-center rounded-xl bg-v2-background-bg-layer-01">
              <TouchPicture kind={draft()} px={36} />
            </div>
            <div class="flex min-w-0 flex-1 flex-col gap-1.5">
              <div class="flex items-center gap-2">
                <input
                  data-action="touch-editor-emoji"
                  class={`${FIELD} w-16 text-center`}
                  aria-label={language.t("touch.editor.emoji")}
                  value={draft().emoji}
                  onInput={(event) => set("emoji", event.currentTarget.value)}
                />
                <label class="cursor-pointer rounded-md border border-v2-border-border-base px-2 py-1 text-[12px] text-v2-text-text-muted hover:bg-v2-background-bg-layer-01">
                  {language.t("touch.editor.upload")}
                  <input
                    data-action="touch-editor-picture"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    class="hidden"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0]
                      if (file === undefined) return
                      void shrink(file)
                        .then((image) => set("image", image))
                        .catch(() => setProblem(language.t("touch.editor.badPicture")))
                    }}
                  />
                </label>
                <Show when={draft().image}>
                  <button
                    type="button"
                    data-action="touch-editor-picture-clear"
                    class="text-[12px] text-v2-text-text-faint hover:underline"
                    onClick={() => setDraft(({ image: _, ...rest }) => rest)}
                  >
                    {language.t("touch.editor.noPicture")}
                  </button>
                </Show>
              </div>
              <input
                data-action="touch-editor-label"
                class={FIELD}
                placeholder={language.t("touch.editor.label")}
                value={draft().label}
                onInput={(event) => set("label", event.currentTarget.value)}
              />
            </div>
          </div>
          <label class={LABEL}>
            {language.t("touch.editor.given")}
            <input
              data-action="touch-editor-given"
              class={FIELD}
              placeholder="pats your back"
              value={draft().given}
              onInput={(event) => set("given", event.currentTarget.value)}
            />
          </label>
          <label class={LABEL}>
            {language.t("touch.editor.felt")}
            <input
              data-action="touch-editor-felt"
              class={FIELD}
              placeholder="patted your back"
              value={draft().felt}
              onInput={(event) => set("felt", event.currentTarget.value)}
            />
          </label>
          <div class="flex flex-col gap-1 text-[12px] text-v2-text-text-muted">
            <span>{language.t("touch.editor.manner")}</span>
            <TouchMannerButtons action="touch-editor-manner" manner={draft().manner} onPick={(manner) => set("manner", manner)} />
          </div>
          <div class="flex flex-col gap-1 text-[12px] text-v2-text-text-muted">
            <span>{language.t("touch.editor.action")}</span>
            <div role="radiogroup" aria-label={language.t("touch.editor.action")} class="grid grid-cols-5 gap-1">
              <For each={[null, ...Touch.ACTIONS] as const}>
                {(action) => (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={draft().action === action}
                    data-action="touch-editor-action"
                    data-touch-action={action ?? "none"}
                    title={language.t(`touch.action.${action ?? "none"}.hint`)}
                    class="rounded-md border px-1 py-1 text-[12px]"
                    classList={{
                      "border-[#d4af37] bg-[#d4af37]/15 text-v2-text-text-base": draft().action === action,
                      "border-v2-border-border-base hover:bg-v2-background-bg-layer-01": draft().action !== action,
                    }}
                    onClick={() => set("action", action)}
                  >
                    {language.t(`touch.action.${action ?? "none"}`)}
                  </button>
                )}
              </For>
            </div>
          </div>
          <label class="flex items-start gap-2 text-[12px] text-v2-text-text-muted">
            <input
              type="checkbox"
              data-action="touch-editor-user-only"
              class="mt-0.5 accent-[#d4af37]"
              checked={draft().userOnly}
              onChange={(event) => set("userOnly", event.currentTarget.checked)}
            />
            <span class="flex flex-col">
              <span class="text-v2-text-text-base">{language.t("touch.editor.userOnly")}</span>
              <span data-slot="touch-editor-user-only-hint">{language.t("touch.editor.userOnly.hint")}</span>
            </span>
          </label>
          <p data-slot="touch-editor-preview" class="rounded-md bg-v2-background-bg-layer-01 px-2 py-1.5 text-[12px] italic text-v2-text-text-muted">
            *{preview()}*
          </p>
          <p data-slot="touch-editor-feelings" class="text-[12px] text-v2-text-text-muted">
            {language.t("touch.editor.feelings.classified")}
          </p>
          <Show when={problem()}>
            <p data-slot="touch-editor-problem" class="text-[12px] text-[#e5484d]">
              {problem()}
            </p>
          </Show>
        </div>
        <div class="flex items-center gap-2 border-t border-v2-border-border-base px-4 py-3">
          <Show when={props.kind !== undefined && props.onRemove !== undefined && (!props.kind.builtin || props.kind.changed)}>
            <button
              type="button"
              data-action="touch-editor-remove"
              class="rounded-md px-3 py-1.5 text-[12px] text-[#e5484d] hover:bg-v2-background-bg-layer-01"
              onClick={() => void remove()}
            >
              {props.kind!.builtin ? language.t("touch.editor.reset") : language.t("touch.editor.delete")}
            </button>
          </Show>
          <span class="flex-1" />
          <button
            type="button"
            class="rounded-md px-3 py-1.5 text-[12px] text-v2-text-text-muted hover:bg-v2-background-bg-layer-01"
            onClick={props.onDismiss}
          >
            {language.t("touch.editor.cancel")}
          </button>
          <button
            type="button"
            data-action="touch-editor-save"
            disabled={saving()}
            class="rounded-md bg-[#d4af37] px-3 py-1.5 text-[12px] font-medium text-[#24123a] hover:brightness-110 disabled:opacity-60"
            onClick={() => void save()}
          >
            {language.t("touch.editor.save")}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
