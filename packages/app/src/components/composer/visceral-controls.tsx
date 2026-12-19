import { EmojiPalette } from "@novaclaw/core/visceral/emoji"
import { Touch } from "@novaclaw/core/visceral/touch"
import { Icon } from "@novaclaw/ui/v2/icon"
import { IconButtonV2 } from "@novaclaw/ui/v2/icon-button-v2"
import { TooltipV2 } from "@novaclaw/ui/v2/tooltip-v2"
import { type Component, For, type JSX, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { Portal } from "solid-js/web"
import { useLanguage } from "@/context/language"
import { emojiDrawable } from "@/utils/emoji-support"

const BUTTON_CLASS = "size-7 rounded-md p-[6px] text-v2-icon-icon-muted"
const PANEL_CLASS =
  "fixed z-[80] flex flex-col overflow-clip rounded-xl border border-v2-border-border-base bg-v2-background-bg-base shadow-[var(--v2-elevation-raised)]"
const VIEWPORT_MARGIN_PX = 8
const PANEL_GAP_PX = 8
export const PANEL_WIDTH = "min(19rem, 100vw - 1rem)"
export const WIDE_PANEL_WIDTH = "min(30rem, 100vw - 1rem)"
const SEARCH_CLASS =
  "w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2.5 py-1.5 text-[13px] text-v2-text-text-base outline-none placeholder:text-v2-text-text-faint focus:border-[var(--v2-accent,#d4af37)]"

export const palettePlacement = (
  anchor: { top: number; left: number },
  viewportHeight: number,
  width: string = PANEL_WIDTH,
): JSX.CSSProperties => ({
  width,
  left: `max(${VIEWPORT_MARGIN_PX}px, min(${Math.round(anchor.left)}px, calc(100vw - ${width} - ${VIEWPORT_MARGIN_PX}px)))`,
  bottom: `${Math.round(viewportHeight - anchor.top + PANEL_GAP_PX)}px`,
  "max-height": `${Math.max(0, Math.round(anchor.top - PANEL_GAP_PX - VIEWPORT_MARGIN_PX))}px`,
})

const focusSearch = (input: HTMLInputElement | undefined) =>
  setTimeout(() => {
    if (window.matchMedia?.("(pointer: fine)").matches) input?.focus()
  }, 0)

export const ComposerPalette: Component<{
  component: string
  action: string
  slot: string
  icon: JSX.Element
  label: string
  title: string
  disabled?: boolean
  style?: JSX.CSSProperties
  open: boolean
  onOpenChange: (open: boolean) => void
  width?: string
  class?: string
  children: JSX.Element
}> = (props) => {
  let trigger: HTMLDivElement | undefined
  let panel: HTMLDivElement | undefined
  const [placement, setPlacement] = createSignal<JSX.CSSProperties>({})
  const place = () => {
    if (trigger) setPlacement(palettePlacement(trigger.getBoundingClientRect(), window.innerHeight, props.width))
  }
  const inside = (target: EventTarget | null) =>
    target instanceof Node && (trigger?.contains(target) === true || panel?.contains(target) === true)
  const outside = (event: Event) => {
    if (props.open && !inside(event.target)) props.onOpenChange(false)
  }
  const escape = (event: KeyboardEvent) => {
    if (event.key === "Escape" && props.open) props.onOpenChange(false)
  }
  onMount(() => {
    document.addEventListener("pointerdown", outside, true)
    document.addEventListener("keydown", escape, true)
    window.addEventListener("resize", place)
    onCleanup(() => {
      document.removeEventListener("pointerdown", outside, true)
      document.removeEventListener("keydown", escape, true)
      window.removeEventListener("resize", place)
    })
  })
  const toggle = () => {
    if (!props.open) place()
    props.onOpenChange(!props.open)
  }
  return (
    <div ref={trigger} data-component={props.component}>
      <TooltipV2 placement="top" value={props.label}>
        <IconButtonV2
          data-action={props.action}
          type="button"
          icon={props.icon}
          variant="ghost-muted"
          class={BUTTON_CLASS}
          style={props.style}
          disabled={props.disabled}
          aria-expanded={props.open}
          aria-label={props.label}
          onClick={toggle}
        />
      </TooltipV2>
      <Show when={props.open}>
        <Portal>
          <div
            ref={panel}
            data-slot={props.slot}
            role="dialog"
            aria-label={props.title}
            class={`${PANEL_CLASS} ${props.class ?? ""}`}
            style={placement()}
          >
            {props.children}
          </div>
        </Portal>
      </Show>
    </div>
  )
}

export const ComposerEmojiPicker: Component<{
  onPick: (emoji: string) => void
  disabled?: boolean
  style?: JSX.CSSProperties
}> = (props) => {
  const language = useLanguage()
  const [open, setOpen] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [pointed, setPointed] = createSignal<string>()
  const found = createMemo(() =>
    query().trim() === "" ? undefined : EmojiPalette.search(query()).filter((entry) => emojiDrawable(entry.emoji)),
  )
  let scroller: HTMLDivElement | undefined
  let searchBox: HTMLInputElement | undefined
  const openChange = (next: boolean) => {
    setOpen(next)
    if (!next) return
    setQuery("")
    setPointed(undefined)
    focusSearch(searchBox)
  }
  const jump = (groupID: string) => {
    setQuery("")
    scroller?.querySelector(`[data-emoji-group="${groupID}"]`)?.scrollIntoView({ block: "start" })
  }
  const heading = (text: string) => (
    <div class="px-1 pb-1 pt-2 text-[11px] uppercase tracking-wide text-v2-text-text-faint first:pt-0">{text}</div>
  )
  const cell = (emoji: string) => (
    <button
      type="button"
      data-action="prompt-emoji-pick"
      data-emoji={emoji}
      title={EmojiPalette.named(emoji)?.name}
      aria-label={EmojiPalette.named(emoji)?.name ?? emoji}
      class="flex h-9 w-full items-center justify-center rounded-md text-[22px] leading-none hover:bg-v2-background-bg-layer-01 active:scale-125"
      onPointerEnter={() => setPointed(emoji)}
      onClick={() => props.onPick(emoji)}
    >
      {emoji}
    </button>
  )
  const grid = (emojis: readonly string[]) => (
    <div class="grid grid-cols-[repeat(auto-fill,minmax(2.25rem,1fr))] gap-0.5">
      <For each={emojis}>{cell}</For>
    </div>
  )
  return (
    <ComposerPalette
      component="composer-emoji"
      action="prompt-emoji"
      slot="emoji-palette"
      icon={<Icon name="face-smile" />}
      label={language.t("prompt.emoji.open")}
      title={language.t("prompt.emoji.title")}
      disabled={props.disabled}
      style={props.style}
      open={open()}
      onOpenChange={openChange}
      width={WIDE_PANEL_WIDTH}
    >
      <div class="shrink-0 p-2 pb-1">
        <input
          ref={(element) => (searchBox = element)}
          data-action="prompt-emoji-search"
          type="search"
          class={SEARCH_CLASS}
          placeholder={language.t("prompt.emoji.search")}
          aria-label={language.t("prompt.emoji.search")}
          spellcheck={false}
          autocomplete="off"
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return
            event.preventDefault()
            const best = found()?.[0]
            if (best) props.onPick(best.emoji)
          }}
        />
      </div>
      <div
        ref={(element) => (scroller = element)}
        data-slot="emoji-scroller"
        class="h-[min(24rem,55vh)] min-h-0 shrink overflow-y-auto overscroll-contain px-2 pb-2"
      >
        <Show
          when={found()}
          fallback={
            <>
              {heading(language.t("prompt.emoji.frequent"))}
              {grid(EmojiPalette.FREQUENT)}
              <For each={EmojiPalette.GROUPS}>
                {(group) => (
                  <div data-emoji-group={group.id}>
                    {heading(group.name)}
                    {grid(group.emojis.filter(emojiDrawable))}
                  </div>
                )}
              </For>
            </>
          }
        >
          {(results) => (
            <Show
              when={results().length > 0}
              fallback={
                <div data-slot="emoji-none" class="px-1 py-6 text-center text-[13px] text-v2-text-text-muted">
                  {language.t("prompt.emoji.none", { query: query().trim() })}
                </div>
              }
            >
              <div data-slot="emoji-results">{grid(results().map((entry) => entry.emoji))}</div>
            </Show>
          )}
        </Show>
      </div>
      <div
        data-slot="emoji-pointed"
        class="flex h-8 shrink-0 items-center gap-2 border-t border-v2-border-border-base px-3 text-[12px] text-v2-text-text-muted"
      >
        <Show when={pointed()} fallback={<span class="text-v2-text-text-faint">{language.t("prompt.emoji.hint")}</span>}>
          {(emoji) => (
            <>
              <span class="text-[18px] leading-none">{emoji()}</span>
              <span class="truncate">{EmojiPalette.named(emoji())?.name}</span>
            </>
          )}
        </Show>
      </div>
      <div class="flex shrink-0 items-center justify-between border-t border-v2-border-border-base px-2 py-1">
        <For each={EmojiPalette.GROUPS}>
          {(group) => (
            <button
              type="button"
              data-action="prompt-emoji-group"
              data-group={group.id}
              title={group.name}
              aria-label={group.name}
              class="flex size-8 items-center justify-center rounded-md text-[17px] opacity-70 hover:bg-v2-background-bg-layer-01 hover:opacity-100"
              onClick={() => jump(group.id)}
            >
              {group.icon}
            </button>
          )}
        </For>
      </div>
    </ComposerPalette>
  )
}

export const touchMatches = (kind: Touch.Kind, query: string): boolean => {
  const terms = query.toLowerCase().split(/\s+/).filter((term) => term !== "")
  const text = `${kind.label} ${kind.id.replaceAll("_", " ")} ${kind.given} ${kind.emoji}`.toLowerCase()
  return terms.every((term) => text.includes(term))
}

export const LONG_PRESS_MS = 550

export const ComposerTouchPalette: Component<{
  onTouch: (touch: Touch.Kind, manner: Touch.Manner) => void
  kinds?: readonly Touch.Kind[]
  onEdit?: (touch: Touch.Kind | undefined) => void
  name?: string
  disabled?: boolean
  style?: JSX.CSSProperties
}> = (props) => {
  const language = useLanguage()
  const [open, setOpen] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [manner, setManner] = createSignal<Touch.Manner>(Touch.DEFAULT_MANNER)
  const shown = createMemo(() => (props.kinds ?? Touch.PALETTE).filter((kind) => touchMatches(kind, query())))
  let searchBox: HTMLInputElement | undefined
  const openChange = (next: boolean) => {
    setOpen(next)
    if (!next) return
    setQuery("")
    focusSearch(searchBox)
  }
  let pressed: ReturnType<typeof setTimeout> | undefined
  let longPressed = false
  const pick = (kind: Touch.Kind) => {
    if (longPressed) {
      longPressed = false
      return
    }
    setOpen(false)
    props.onTouch(kind, manner())
  }
  const edit = (kind: Touch.Kind | undefined) => {
    if (props.onEdit === undefined) return
    setOpen(false)
    props.onEdit(kind)
  }
  const holdStart = (kind: Touch.Kind) => {
    if (props.onEdit === undefined) return
    longPressed = false
    clearTimeout(pressed)
    pressed = setTimeout(() => {
      longPressed = true
      edit(kind)
    }, LONG_PRESS_MS)
  }
  const holdEnd = () => clearTimeout(pressed)
  return (
    <ComposerPalette
      component="composer-touch"
      action="prompt-touch"
      slot="touch-palette"
      icon={<Icon name="hand" />}
      label={language.t("prompt.touch.open")}
      title={language.t("prompt.touch.title")}
      disabled={props.disabled}
      style={props.style}
      open={open()}
      onOpenChange={openChange}
      width={WIDE_PANEL_WIDTH}
      class="p-2"
    >
      <input
        ref={(element) => (searchBox = element)}
        data-action="prompt-touch-search"
        type="search"
        class={`${SEARCH_CLASS} mb-2 shrink-0`}
        placeholder={language.t("prompt.touch.search")}
        aria-label={language.t("prompt.touch.search")}
        spellcheck={false}
        autocomplete="off"
        value={query()}
        onInput={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return
          event.preventDefault()
          const best = shown()[0]
          if (best) pick(best)
        }}
      />
      <TouchMannerButtons action="prompt-touch-manner" manner={manner()} onPick={setManner} class="px-1 pb-2" />
      <Show when={shown().length === 0}>
        <div data-slot="touch-none" class="px-1 py-4 text-center text-[13px] text-v2-text-text-muted">
          {language.t("prompt.touch.none", { query: query().trim() })}
        </div>
      </Show>
      <div class="grid max-h-[min(24rem,55vh)] min-h-0 grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))] gap-1 overflow-y-auto overscroll-contain">
        <For each={shown()}>
          {(kind) => (
            <button
              type="button"
              data-action="prompt-touch-pick"
              data-touch={kind.id}
              title={props.onEdit === undefined ? undefined : language.t("prompt.touch.editHint")}
              class="flex flex-col items-center gap-1 rounded-lg px-1 py-2 hover:bg-v2-background-bg-layer-01 active:scale-110"
              onClick={() => pick(kind)}
              onContextMenu={(event) => {
                if (props.onEdit === undefined) return
                event.preventDefault()
                edit(kind)
              }}
              onPointerDown={(event) => event.pointerType === "touch" && holdStart(kind)}
              onPointerUp={holdEnd}
              onPointerLeave={holdEnd}
              onPointerCancel={holdEnd}
            >
              <Show when={kind.image} fallback={<span class="text-[26px] leading-none">{kind.emoji}</span>}>
                {(image) => <img src={image()} alt="" class="size-[30px] object-contain" />}
              </Show>
              <span class="text-center text-[12px] leading-tight text-v2-text-text-muted">{kind.label}</span>
            </button>
          )}
        </For>
        <Show when={props.onEdit !== undefined}>
          <button
            type="button"
            data-action="prompt-touch-new"
            class="flex flex-col items-center gap-0.5 rounded-lg border border-dashed border-v2-border-border-base px-1 py-1.5 hover:bg-v2-background-bg-layer-01"
            onClick={() => edit(undefined)}
          >
            <span class="text-[22px] leading-none text-v2-text-text-faint">+</span>
            <span class="text-[11px] leading-tight text-v2-text-text-muted">{language.t("prompt.touch.new")}</span>
          </button>
        </Show>
      </div>
    </ComposerPalette>
  )
}

export const TouchMannerButtons: Component<{
  action: string
  manner: Touch.Manner
  onPick: (manner: Touch.Manner) => void
  class?: string
}> = (props) => {
  const language = useLanguage()
  return (
    <div role="radiogroup" aria-label={language.t("touch.manner.label")} class={`grid shrink-0 grid-cols-5 gap-1 ${props.class ?? ""}`}>
      <For each={Touch.MANNERS}>
        {(manner) => (
          <button
            type="button"
            role="radio"
            data-action={props.action}
            data-manner={manner}
            aria-checked={props.manner === manner}
            title={language.t(`touch.manner.${manner}.hint`)}
            class="truncate rounded-md border px-1 py-1 text-[11px] leading-tight transition-colors"
            classList={{
              "border-[var(--v2-accent,#d4af37)] bg-[rgba(212,175,55,.16)] text-v2-text-text-base": props.manner === manner,
              "border-v2-border-border-base text-v2-text-text-muted hover:bg-v2-background-bg-layer-01": props.manner !== manner,
            }}
            onClick={() => props.onPick(manner)}
          >
            {language.t(`touch.manner.${manner}`)}
          </button>
        )}
      </For>
    </div>
  )
}

export const MANNER_STRENGTH: Readonly<Record<Touch.Manner, number>> = {
  gently: 0.25,
  casually: 0.4,
  sensually: 0.6,
  intensely: 0.8,
  roughly: 1,
}

export interface TouchBubble {
  readonly id: number
  readonly touch: Touch.Kind
  readonly manner: Touch.Manner
  readonly strength: number
  readonly fading: "no" | "slow" | "fast"
}

export const BUBBLE_HOLD_MS = 4_500
export const BUBBLE_SLOW_FADE_MS = 3_000
export const BUBBLE_FAST_FADE_MS = 450
export const MAX_BUBBLES = 3

export const bubbleHoldMs = (strength: number): number => BUBBLE_HOLD_MS + Math.round(3_500 * strength)

export const bubbleFlash = (manner: Touch.Manner) => {
  const strength = MANNER_STRENGTH[manner]
  return {
    rings: 1 + Math.round(2 * strength),
    sparks: 6 + Math.round(12 * strength),
    glowPx: Math.round(14 + 42 * strength),
    emojiPx: Math.round(26 + 20 * strength),
    beatMs: Math.round(1_500 - 800 * strength),
    popScale: (1.06 + 0.14 * strength).toFixed(2),
  }
}

export const pushBubble = (bubbles: readonly TouchBubble[], next: TouchBubble): TouchBubble[] =>
  [...bubbles.map((bubble) => ({ ...bubble, fading: "fast" as const })), next].slice(-MAX_BUBBLES)

export interface Touched {
  readonly touch?: unknown
  readonly emoji?: unknown
  readonly image?: unknown
  readonly label?: unknown
  readonly given?: unknown
  readonly manner?: unknown
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "")

export const touchOf = (touched: Touched): Touch.Kind | undefined => {
  const id = text(touched.touch)
  const given = text(touched.given)
  if (id === "" || given === "") return undefined
  const image = text(touched.image)
  return {
    id,
    emoji: text(touched.emoji),
    ...(image === "" ? {} : { image }),
    label: text(touched.label) || id,
    given,
    felt: given,
    manner: Touch.named(id)?.manner ?? Touch.DEFAULT_MANNER,
  }
}

export const createTouchBubbles = (schedule: (run: () => void, ms: number) => unknown = setTimeout) => {
  const [bubbles, setBubbles] = createSignal<readonly TouchBubble[]>([])
  let serial = 0
  const drop = (id: number) => setBubbles((shown) => shown.filter((bubble) => bubble.id !== id))
  const fade = (id: number, fading: "slow" | "fast") =>
    setBubbles((shown) =>
      shown.map((bubble) => (bubble.id === id && bubble.fading === "no" ? { ...bubble, fading } : bubble)),
    )
  const show = (touched: Touched) => {
    const touch = touchOf(touched)
    if (touch === undefined) return
    const rawManner = touched.manner
    const id = ++serial
    const manner = Touch.mannerOf(rawManner) ?? touch.manner
    const strength = MANNER_STRENGTH[manner]
    for (const older of bubbles()) schedule(() => drop(older.id), BUBBLE_FAST_FADE_MS)
    setBubbles((shown) => pushBubble(shown, { id, touch, manner, strength, fading: "no" }))
    schedule(() => fade(id, "slow"), bubbleHoldMs(strength))
    schedule(() => drop(id), bubbleHoldMs(strength) + BUBBLE_SLOW_FADE_MS)
  }
  return { bubbles, show }
}

const TOUCH_BUBBLE_CSS = `
@keyframes nc-touch-in{0%{opacity:0;transform:translateY(28px) scale(.55)}55%{opacity:1;transform:translateY(-6px) scale(var(--nc-pop,1.1))}100%{opacity:1;transform:translateY(0) scale(1)}}
@keyframes nc-touch-ring{0%{opacity:.95;transform:translate(-50%,-50%) scale(.5)}100%{opacity:0;transform:translate(-50%,-50%) scale(3.2)}}
@keyframes nc-touch-spark{0%{opacity:0;transform:translate(-50%,-50%) scale(.4)}20%{opacity:1}100%{opacity:0;transform:translate(calc(-50% + var(--nc-dx)),calc(-50% + var(--nc-dy))) scale(1)}}
@keyframes nc-touch-beat{0%,100%{transform:scale(1)}15%{transform:scale(1.22)}30%{transform:scale(.96)}45%{transform:scale(1.12)}}
@keyframes nc-touch-sweep{0%{transform:translateX(-120%) skewX(-20deg)}100%{transform:translateX(320%) skewX(-20deg)}}
.nc-touch-shine{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none}
.nc-touch-shine::after{content:"";position:absolute;top:0;bottom:0;left:0;width:35%;background:linear-gradient(90deg,transparent,rgba(255,232,170,.45),transparent);animation:nc-touch-sweep 1.4s ease-out .25s 2 both}
.nc-touch-ring{position:absolute;left:50%;top:50%;width:100%;height:100%;border-radius:9999px;border:2px solid rgba(240,200,100,.9);box-shadow:0 0 12px rgba(240,200,100,.7);animation:nc-touch-ring 1.1s ease-out both}
.nc-touch-spark{position:absolute;left:50%;top:50%;width:6px;height:6px;border-radius:9999px;background:#ffe49a;box-shadow:0 0 8px 2px rgba(255,210,110,.85);animation:nc-touch-spark 1.1s ease-out both}
.nc-touch-emoji{display:inline-block;animation-name:nc-touch-beat;animation-iteration-count:infinite;animation-timing-function:ease-in-out;filter:drop-shadow(0 0 6px rgba(255,214,120,.8))}
@media (prefers-reduced-motion: reduce){.nc-touch{animation:none!important}.nc-touch-ring,.nc-touch-spark,.nc-touch-shine::after{display:none}.nc-touch-emoji{animation:none}}
`

export const TouchBubbles: Component<{ bubbles: readonly TouchBubble[]; name?: string }> = (props) => {
  const language = useLanguage()
  return (
    <div
      data-slot="touch-bubbles"
      aria-live="polite"
      class="pointer-events-none absolute bottom-full left-1/2 z-[75] mb-3 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col items-center gap-2"
    >
      <For each={props.bubbles}>
        {(bubble) => {
          const flash = bubbleFlash(bubble.manner)
          const alpha = (0.35 + 0.55 * bubble.strength).toFixed(2)
          return (
            <div
              data-slot="touch-bubble"
              data-touch={bubble.touch.id}
              data-manner={bubble.manner}
              data-fading={bubble.fading}
              class="nc-touch relative flex items-center gap-3 overflow-visible py-2 pl-1.5 pr-5 text-[15px] font-medium leading-5 text-[#f6e7b8] ease-out"
              style={{
                opacity: bubble.fading === "no" ? "1" : "0",
                transform:
                  bubble.fading === "fast"
                    ? "translateY(-36px) scale(.85)"
                    : bubble.fading === "slow"
                      ? "translateY(-12px)"
                      : "translateY(0)",
                transition: `opacity ${bubble.fading === "fast" ? BUBBLE_FAST_FADE_MS : BUBBLE_SLOW_FADE_MS}ms ease-out, transform ${bubble.fading === "fast" ? BUBBLE_FAST_FADE_MS : BUBBLE_SLOW_FADE_MS}ms ease-out`,
                "box-shadow": `0 0 ${flash.glowPx}px rgba(212,175,55,${alpha}), 0 0 ${Math.round(flash.glowPx * 2.2)}px rgba(150,80,220,${(0.25 + 0.35 * bubble.strength).toFixed(2)}), inset 0 0 0 1px rgba(232,196,96,.75)`,
                background:
                  "radial-gradient(130% 160% at 15% 0%, rgba(110,58,170,.97), rgba(44,20,74,.97) 55%, rgba(24,10,42,.97))",
                "border-radius": "9999px",
                "--nc-pop": flash.popScale,
                animation: `nc-touch-in ${Math.round(700 - 250 * bubble.strength)}ms cubic-bezier(.2,1.4,.4,1) backwards`,
              }}
            >
              <span aria-hidden="true" class="nc-touch-shine" />
              <span
                class="relative grid shrink-0 place-items-center rounded-full"
                style={{
                  width: `${flash.emojiPx + 18}px`,
                  height: `${flash.emojiPx + 18}px`,
                  background: "radial-gradient(circle, rgba(255,214,120,.55), rgba(212,175,55,.18) 55%, transparent 72%)",
                }}
              >
                <For each={Array.from({ length: flash.rings }, (_, index) => index)}>
                  {(index) => (
                    <span aria-hidden="true" class="nc-touch-ring" style={{ "animation-delay": `${index * 170}ms` }} />
                  )}
                </For>
                <For each={Array.from({ length: flash.sparks }, (_, index) => index)}>
                  {(index) => {
                    const angle = (index / flash.sparks) * Math.PI * 2
                    const reach = 34 + 30 * bubble.strength + (index % 3) * 9
                    return (
                      <span
                        aria-hidden="true"
                        class="nc-touch-spark"
                        style={{
                          "--nc-dx": `${Math.round(Math.cos(angle) * reach)}px`,
                          "--nc-dy": `${Math.round(Math.sin(angle) * reach)}px`,
                          "animation-delay": `${(index % 4) * 60}ms`,
                        }}
                      />
                    )
                  }}
                </For>
                <span
                  class="nc-touch-emoji relative leading-none"
                  style={{ "font-size": `${flash.emojiPx}px`, "animation-duration": `${flash.beatMs}ms` }}
                >
                  <Show when={bubble.touch.image} fallback={bubble.touch.emoji}>
                    {(image) => <img src={image()} alt={bubble.touch.label} class="inline-block size-[1em] rounded-sm object-cover" />}
                  </Show>
                </span>
              </span>
              <span class="relative [text-shadow:0_0_10px_rgba(212,175,55,.45)]">
                {language.t("prompt.touch.given", {
                  name: props.name ?? language.t("prompt.touch.someone"),
                  action: Touch.givenAs(bubble.touch, bubble.manner),
                })}
              </span>
            </div>
          )
        }}
      </For>
      <style>{TOUCH_BUBBLE_CSS}</style>
    </div>
  )
}
