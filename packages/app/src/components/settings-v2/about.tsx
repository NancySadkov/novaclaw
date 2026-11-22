import { type Component, For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { InstallationVersion } from "@novaclaw/core/installation/version"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { publicAssetUrl } from "@/utils/public-asset"
import { CRAWL_PARAGRAPHS, startAboutScene, type AboutScene } from "./about-scene"

type Credit = { name: string; version?: string; license: string }

const CREDITS: Credit[] = [
  { name: "Bun", version: "1.3.14", license: "MIT" },
  { name: "Electron", version: "42.3.3", license: "MIT" },
  { name: "SolidJS", version: "1.9.10", license: "MIT" },
  { name: "Effect", version: "4.0.0-beta.83", license: "MIT" },
  { name: "Drizzle ORM", version: "1.0.0-rc.2", license: "Apache-2.0" },
  { name: "Hono", version: "4.10.7", license: "MIT" },
  { name: "TanStack Query", version: "5.91.4", license: "MIT" },
  { name: "Kobalte", version: "0.13.11", license: "MIT" },
  { name: "Tailwind CSS", version: "4.1.11", license: "MIT" },
  { name: "Vite", version: "7.1.4", license: "MIT" },
  { name: "Shiki", version: "4.2.0", license: "MIT" },
  { name: "Marked", version: "17.0.1", license: "MIT" },
  { name: "Luxon", version: "3.6.1", license: "Apache-2.0" },
  { name: "solid-dnd", version: "0.7.5", license: "MIT" },
  { name: "ghostty-web", license: "MIT" },
]

export const SettingsAboutV2: Component = () => {
  const language = useLanguage()
  const platform = usePlatform()
  const version = () => platform.version ?? InstallationVersion
  const [needsPlay, setNeedsPlay] = createSignal(false)
  const [audioUnavailable, setAudioUnavailable] = createSignal(false)
  const [animated, setAnimated] = createSignal(true)
  let canvas!: HTMLCanvasElement
  let audio!: HTMLAudioElement
  let stage!: HTMLDivElement
  let finale!: HTMLDivElement
  const creditElements: HTMLElement[] = []
  let scene: AboutScene | undefined
  let disposed = false

  const play = (gesture = false) => {
    if (gesture) void scene?.resumeAudio().catch(() => undefined)
    if (scene && audio.paused) {
      try {
        audio.currentTime = scene.clock()
      } catch {}
    }
    void audio.play().then(
      () => {
        if (!disposed) setNeedsPlay(false)
      },
      () => {
        if (!disposed) setNeedsPlay(true)
      },
    )
  }

  const onAudioError = () => setAudioUnavailable(true)

  onMount(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    scene = startAboutScene({ canvas, audio, stage, credits: creditElements, finale })
    setAnimated(scene !== undefined && !reducedMotion)
    audio.addEventListener("error", onAudioError)
    play(true)
    onCleanup(() => {
      disposed = true
      audio.pause()
      audio.currentTime = 0
      audio.removeEventListener("error", onAudioError)
      scene?.stop()
    })
  })

  const roll = [
    { name: language.t("settings.about.credits.title"), kicker: true },
    ...CREDITS.map((credit) => ({ ...credit, kicker: false })),
    { name: language.t("settings.about.more"), kicker: true, note: true },
  ]

  return (
    <div class="settings-v2-about" ref={stage} data-animated={animated() ? "true" : "false"}>
      <audio ref={audio} preload="auto" loop aria-hidden="true">
        <source src={publicAssetUrl("assets/audio/nova.ogg")} type="audio/ogg" />
        <source src={publicAssetUrl("assets/audio/nova.aac")} type="audio/aac" />
      </audio>
      <div
        class="settings-v2-about-stage"
        onPointerDown={() => {
          if (needsPlay()) play(true)
        }}
        onKeyDown={(event) => {
          if (needsPlay() && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault()
            play(true)
          }
        }}
        tabIndex={needsPlay() ? 0 : -1}
      >
        <canvas ref={canvas} class="settings-v2-about-canvas" aria-hidden="true" />
        <div class="settings-v2-about-roll" aria-hidden="true">
          <For each={roll}>
            {(item, index) => (
              <div
                class="settings-v2-about-float"
                classList={{ "is-kicker": item.kicker, "is-note": "note" in item }}
                ref={(element) => {
                  creditElements[index()] = element
                }}
              >
                <span class="settings-v2-about-float-name">{item.name}</span>
                <Show when={!item.kicker && "license" in item}>
                  <span class="settings-v2-about-float-meta">
                    {"version" in item && item.version ? `${item.version} · ` : ""}
                    {"license" in item ? item.license : ""}
                  </span>
                </Show>
              </div>
            )}
          </For>
          <div class="settings-v2-about-finale" ref={finale}>
            <span class="settings-v2-about-finale-title">NovaClaw</span>
            <span class="settings-v2-about-finale-sub">The Unsleeping Eye</span>
            <span class="settings-v2-about-finale-meta">v{version()}</span>
            <span class="settings-v2-about-finale-meta">{language.t("settings.about.author")}</span>
          </div>
        </div>
        <div class="settings-v2-about-static">
          <div class="settings-v2-about-static-inner">
            <p class="settings-v2-about-static-kicker">Episode ∞</p>
            <h2 class="settings-v2-about-static-title">The Unsleeping Eye</h2>
            <For each={CRAWL_PARAGRAPHS}>{(paragraph) => <p class="settings-v2-about-static-verse">{paragraph}</p>}</For>
            <p class="settings-v2-about-static-name">
              NovaClaw
              <span>v{version()}</span>
              <span>{language.t("settings.about.author")}</span>
            </p>
            <span class="settings-v2-about-static-kicker">{language.t("settings.about.credits.title")}</span>
            <ul class="settings-v2-about-credits">
              <For each={CREDITS}>
                {(credit) => (
                  <li class="settings-v2-about-credit">
                    <span>{credit.name}</span>
                    <span class="settings-v2-about-credit-meta">
                      {credit.version ? `${credit.version} · ` : ""}
                      {credit.license}
                    </span>
                  </li>
                )}
              </For>
            </ul>
            <p class="settings-v2-about-note">{language.t("settings.about.more")}</p>
          </div>
        </div>
        <Show
          when={audioUnavailable()}
          fallback={
            <Show when={needsPlay() && animated()}>
              <span class="settings-v2-about-audio-hint" role="status">
                Click or tap for sound
              </span>
            </Show>
          }
        >
          <span class="settings-v2-about-audio-hint" role="status">
            Soundtrack unavailable
          </span>
        </Show>
      </div>
    </div>
  )
}
