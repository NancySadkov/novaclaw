import { Component, createEffect, createMemo, createSignal, For, Index, onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Persist, persisted } from "@/utils/persist"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { useNavigate } from "@solidjs/router"
import {
  DragDropProvider,
  DragDropSensors,
  SortableProvider,
  closestCenter,
  createSortable,
  type DragEvent,
} from "@thisbeyond/solid-dnd"
import { useDialog } from "@novaclaw/ui/context/dialog"
import { useBuiltinApps } from "@/apps/builtins"
import { useManifestApps } from "@/apps/manifest-apps"
import { deletePersistedApp } from "@/apps/persisted"
import { useConfirm } from "@/components/dialog-confirm"
import { useExpertise } from "@/context/expertise"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { ServerConnection, serverName, useServer } from "@/context/server"
import { showToast } from "@/utils/toast"
import { failureDescription } from "@/utils/failure-copy"
import { createSettledResource } from "@/utils/settled-resource"
import { registeredApps, type HomeApp } from "@/apps/registry"
import { listDeployedRecipes, undeployRecipe, type RecipeDeployment } from "@/utils/recipe-api"
import { createRecipeLauncher } from "@/components/recipe-launcher"
import { AppTile } from "./app-tile"
import { HelpTour } from "./help-tour"
import { createHomeTileClickGuard } from "./home-tile-click-guard"
import { NewAgentBar } from "./new-agent-bar"

const PER_PAGE = 24

const RENAMED_IDS: Readonly<Record<string, string>> = { chats: "contacts", tasks: "contacts" }

function applyOrder(apps: HomeApp[], order: string[]): HomeApp[] {
  const byId = new Map(apps.map((app) => [app.id, app]))
  const out: HomeApp[] = []
  for (const id of order) {
    const app = byId.get(id)
    if (app) {
      out.push(app)
      byId.delete(id)
    }
  }
  for (const app of apps) if (byId.has(app.id)) out.push(app)
  return out
}

const SortableTile: Component<{
  app: HomeApp
  shouldSuppressOpen: () => boolean
  onDelete?: (app: HomeApp) => void
  onContextAction?: (app: HomeApp, event: MouseEvent) => void
}> = (props) => {
  // eslint-disable-next-line solid/reactivity -- sortable identity is stable per mount
  const sortable = createSortable(props.app.id)
  return (
    <div
      use:sortable
      data-home-app-id={props.app.id}
      class="home-app-slot touch-auto"
      data-hero={props.app.hero ? "true" : undefined}
      classList={{
        "opacity-30": sortable.isActiveDraggable,
      }}
    >
      <AppTile
        app={props.app}
        shouldSuppressOpen={props.shouldSuppressOpen}
        onDelete={props.onDelete}
        onContextAction={props.onContextAction}
      />
    </div>
  )
}

const isRemovable = (app: HomeApp) => app.source === "agent"

export const HomeScreen: Component = () => {
  const builtins = useBuiltinApps()
  const manifestApps = useManifestApps()
  const navigate = useNavigate()
  const server = useServer()
  const global = useGlobal()
  const connection = createMemo(() => server.current ?? global.servers.list()[0])
  const [deployed, { refetch: refreshDeployed }] = createSettledResource(
    () => connection()?.http,
    (http) => listDeployedRecipes(http),
  )
  type ContextTarget =
    | { readonly kind: "recipe"; readonly recipe: RecipeDeployment; readonly x: number; readonly y: number }
    | { readonly kind: "instance"; readonly key: string; readonly label: string; readonly x: number; readonly y: number }
  const [contextTarget, setContextTarget] = createSignal<ContextTarget>()
  const [renaming, setRenaming] = createSignal<string | undefined>(undefined)
  const [home, setHome, , homeReady] = persisted(
    Persist.global("home"),
    createStore({ order: [] as string[], helpSeen: false }),
  )
  const shortcutApps = createMemo<HomeApp[]>(() =>
    server.shortcuts.map((shortcut) => {
      const connected = () => server.key === shortcut.key
      const target = () => server.list.find((conn) => ServerConnection.key(conn) === shortcut.key)
      return {
        id: `instance:${shortcut.key}`,
        title: shortcut.label,
        icon: "community",
        tile: "/assets/skin/glyphs/swarm-generated.png",
        tileNeedsFrame: true,
        accent: connected() ? "#34d399" : "#7062ae",
        source: "builtin",
        get subtitle() {
          return connected() ? "Connected · click to disconnect" : `Connect to ${target() ? serverName(target()) : shortcut.key}`
        },
        open: () => {
          if (connected()) {
            server.disconnect()
            return
          }
          if (target()) server.setActive(ServerConnection.Key.make(shortcut.key))
          else showToast({ variant: "error", title: `${shortcut.label} is no longer in your instances` })
        },
      } satisfies HomeApp
    }),
  )
  const launcher = createRecipeLauncher(connection)
  const deployedApps = createMemo<HomeApp[]>(() =>
    (deployed() ?? []).map((recipe) => ({
      id: `deployed:${recipe.slug}`,
      title: recipe.name,
      icon: "sparkles",
      tile: "/assets/skin/tiles/recipes.png",
      accent: "#b396dc",
      source: "builtin",
      subtitle: recipe.state === "deploying" ? "Deploying · open Manager chat" : recipe.description || "Launch recipe",
      open: () => void launcher.open(recipe),
    })),
  )
  const { atLeast } = useExpertise()
  const order = () => home.order.map((id) => RENAMED_IDS[id] ?? id)
  const setOrder = (next: string[] | ((ids: string[]) => string[])) =>
    setHome("order", typeof next === "function" ? next(order()) : next)
  const apps = createMemo<HomeApp[]>(() =>
    applyOrder(
      [...builtins(), ...shortcutApps(), ...manifestApps(), ...registeredApps(), ...deployedApps()].filter((app) =>
        atLeast(app.minLevel ?? "normal"),
      ),
      order(),
    ),
  )
  const pages = createMemo<HomeApp[][]>(() => {
    const all = apps()
    const out: HomeApp[][] = []
    for (let i = 0; i < all.length; i += PER_PAGE) out.push(all.slice(i, i + PER_PAGE))
    return out.length ? out : [all]
  })
  const [page, setPage] = createSignal(0)
  let scroller: HTMLDivElement | undefined
  const dialog = useDialog()
  const confirm = useConfirm()
  const language = useLanguage()

  const undeploy = async (recipe: RecipeDeployment) => {
    setContextTarget(undefined)
    const conn = connection()
    if (!conn) return
    const proceed = await confirm({
      title: `Undeploy ${recipe.name}?`,
      description:
        "Retire the project's team and remove its folder, generated files and Home icon. Your editable recipe stays in Recipes Studio.",
      confirmLabel: "Undeploy",
      destructive: true,
    })
    if (!proceed) return
    try {
      await undeployRecipe(conn.http, recipe.slug)
      await refreshDeployed()
      showToast({ variant: "success", title: `${recipe.name} undeployed` })
    } catch (error) {
      showToast({ variant: "error", title: `Could not undeploy ${recipe.name}`, description: failureDescription(error) })
    }
  }

  onMount(() => {
    const refresh = () => void refreshDeployed()
    window.addEventListener("focus", refresh)
    window.addEventListener("novaclaw:recipe-deployed", refresh)
    onCleanup(() => {
      window.removeEventListener("focus", refresh)
      window.removeEventListener("novaclaw:recipe-deployed", refresh)
    })
  })

  const deleteApp = async (app: HomeApp) => {
    if (!isRemovable(app)) return
    const proceed = await confirm({
      title: language.t("home.launcher.delete.title", { app: app.title }),
      description: language.t("home.launcher.delete.description"),
      confirmLabel: language.t("home.launcher.delete.confirm"),
    })
    if (!proceed) return
    const conn = server.current ?? global.servers.list()[0]
    if (!conn) return
    const removed = await deletePersistedApp(conn.http, app.id, ServerConnection.key(conn))
    if (!removed) {
      showToast({ variant: "error", title: language.t("home.launcher.delete.failed", { app: app.title }) })
      return
    }
    setOrder((ids) => ids.filter((id) => id !== app.id))
    showToast({ variant: "success", title: language.t("home.launcher.delete.done", { app: app.title }) })
  }

  const clickGuard = createHomeTileClickGuard()
  const shouldSuppressOpen = () => clickGuard.shouldSuppress()

  onMount(() => {
    if (typeof window === "undefined") return
    const onDown = (e: PointerEvent) => {
      const tile = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-home-app-id]") : undefined
      if (!tile || !scroller?.contains(tile) || !tile.dataset.homeAppId) {
        clickGuard.clear(e.pointerId)
        return
      }
      clickGuard.begin({ pointerID: e.pointerId, x: e.clientX, y: e.clientY })
    }
    const onMove = (e: PointerEvent) => {
      clickGuard.move({ pointerID: e.pointerId, x: e.clientX, y: e.clientY })
    }
    const onUp = (e: PointerEvent) => {
      if (!clickGuard.end(e.pointerId)) return
      setTimeout(() => clickGuard.clear(), 0)
    }
    const onCancel = (e: PointerEvent) => {
      if (clickGuard.end(e.pointerId)) clickGuard.clear()
    }
    const onBlur = () => clickGuard.clear()
    window.addEventListener("pointerdown", onDown, true)
    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
    window.addEventListener("pointercancel", onCancel, true)
    window.addEventListener("blur", onBlur)
    onCleanup(() => {
      window.removeEventListener("blur", onBlur)
      window.removeEventListener("pointercancel", onCancel, true)
      window.removeEventListener("pointerdown", onDown, true)
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
    })
  })

  const onDragEnd = (event: DragEvent) => {
    const { draggable, droppable } = event
    if (!draggable || !droppable || draggable.id === droppable.id) return
    const ids = apps().map((app) => app.id)
    const from = ids.indexOf(String(draggable.id))
    const to = ids.indexOf(String(droppable.id))
    if (from < 0 || to < 0) return
    ids.splice(to, 0, ...ids.splice(from, 1))
    setOrder(ids)
  }

  createEffect(() => {
    if (!homeReady() || home.helpSeen) return
    setHome("helpSeen", true)
    void dialog.show(() => <HelpTour />)
  })

  const removeShortcut = async (key: string, label: string) => {
    setContextTarget(undefined)
    const proceed = await confirm({
      title: `Remove ${label} from Home?`,
      description: "The instance stays in Settings → Instances; only this icon goes.",
      confirmLabel: "Remove",
      destructive: true,
    })
    if (!proceed) return
    server.unpin(ServerConnection.Key.make(key))
    setOrder((ids) => ids.filter((id) => id !== `instance:${key}`))
  }

  const renameShortcut = (key: string, label: string) => {
    const next = label.trim()
    setContextTarget(undefined)
    setRenaming(undefined)
    if (next) server.pin(ServerConnection.Key.make(key), next)
  }

  const onScroll = () => {
    if (scroller) setPage(Math.round(scroller.scrollLeft / Math.max(1, scroller.clientWidth)))
  }
  const goto = (i: number) => scroller?.scrollTo({ left: i * scroller.clientWidth, behavior: "smooth" })
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowRight") goto(Math.min(page() + 1, pages().length - 1))
    if (e.key === "ArrowLeft") goto(Math.max(page() - 1, 0))
  }

  return (
    <div data-component="home-launcher" tabindex={0} onKeyDown={onKey}>
      <Show when={deployed.failed}>
        <div role="status" class="flex items-center justify-center gap-3 px-3 py-2 text-xs text-v2-state-fg-warning">
          <span>Deployed recipes unavailable.</span>
          <button type="button" class="underline" onClick={() => void refreshDeployed()}>
            Try again
          </button>
        </div>
      </Show>
      {/* No logo, no greeting (owner 2026-07-26). They cost ~7rem above the fold to say nothing the user
          does not know — on a phone that pushed the tiles themselves off screen. The brand still lives in
          the titlebar; the home screen is for launching things. */}
      <DragDropProvider onDragEnd={onDragEnd} collisionDetector={closestCenter}>
        <DragDropSensors />
        <div ref={scroller} onScroll={onScroll} class="home-pages no-scrollbar">
          <SortableProvider ids={apps().map((app) => app.id)}>
            {/* ⚠️ `<Index>` on the PAGES, `<For>` on the tiles (review H2). `pages()` is a fresh
                array of fresh arrays on every recomputation, so `<For>`'s reference keying disposed
                and rebuilt every page — and with it every tile inside — on each drag-release. A page
                has no identity beyond its position, which is exactly what `<Index>` keys on; the
                TILES do have identity, and `builtins.tsx` now keeps theirs stable so `<For>` can
                move them instead of remounting them. */}
            <Index each={pages()}>
              {(pageApps) => (
                <div class="home-page">
                  {/* Shrinkable tracks keep the two-column hero and every app inside narrow phones.
                      The page scrolls vertically when a short window cannot fit the whole grid. */}
                  <div class="home-grid">
                    <For each={pageApps()}>
                      {(app) => (
                        <SortableTile
                          app={app}
                          shouldSuppressOpen={shouldSuppressOpen}
                          {...(isRemovable(app) ? { onDelete: (target: HomeApp) => void deleteApp(target) } : {})}
                          {...(app.id.startsWith("deployed:")
                            ? {
                                onContextAction: (_target: HomeApp, event: MouseEvent) => {
                                  const recipe = (deployed() ?? []).find((item) => `deployed:${item.slug}` === app.id)
                                  if (recipe) setContextTarget({ kind: "recipe", recipe, x: event.clientX, y: event.clientY })
                                },
                              }
                            : app.id.startsWith("instance:")
                              ? {
                                  onContextAction: (target: HomeApp, event: MouseEvent) => {
                                    setRenaming(undefined)
                                    setContextTarget({
                                      kind: "instance",
                                      key: target.id.slice("instance:".length),
                                      label: target.title,
                                      x: event.clientX,
                                      y: event.clientY,
                                    })
                                  },
                                }
                              : {})}
                        />
                      )}
                    </For>
                  </div>
                </div>
              )}
            </Index>
          </SortableProvider>
        </div>
      </DragDropProvider>
      <Show when={contextTarget()}>
        {(target) => (
          <>
            <div
              class="fixed inset-0 z-50"
              onClick={() => setContextTarget(undefined)}
              onContextMenu={(event) => {
                event.preventDefault()
                setContextTarget(undefined)
              }}
            />
            <div
              role="menu"
              class="fixed z-50 rounded-xl border border-v2-border-border-strong bg-v2-background-bg-layer-03 p-1 shadow-2xl"
              style={{
                left: `${Math.min(target().x, window.innerWidth - 190)}px`,
                top: `${Math.min(target().y, window.innerHeight - 55)}px`,
              }}
            >
              <Show when={target().kind === "recipe" ? (target() as Extract<ContextTarget, { kind: "recipe" }>) : undefined}>
                {(recipeTarget) => (
                  <button
                    role="menuitem"
                    type="button"
                    class="rounded-lg px-4 py-2 text-sm text-v2-text-text-base hover:bg-v2-background-bg-layer-04"
                    onClick={() => void undeploy(recipeTarget().recipe)}
                  >
                    Undeploy {recipeTarget().recipe.name}
                  </button>
                )}
              </Show>
              <Show when={target().kind === "instance" ? (target() as Extract<ContextTarget, { kind: "instance" }>) : undefined}>
                {(shortcut) => (
                  <div class="flex flex-col" data-slot="instance-shortcut-menu">
                    <Show
                      when={renaming() === shortcut().key}
                      fallback={
                        <button
                          role="menuitem"
                          type="button"
                          class="rounded-lg px-4 py-2 text-left text-sm text-v2-text-text-base hover:bg-v2-background-bg-layer-04"
                          onClick={() => setRenaming(shortcut().key)}
                        >
                          Rename
                        </button>
                      }
                    >
                      <form
                        class="p-1"
                        onSubmit={(event) => {
                          event.preventDefault()
                          const input = event.currentTarget.elements.namedItem("label") as HTMLInputElement | null
                          renameShortcut(shortcut().key, input?.value ?? "")
                        }}
                      >
                        <TextInputV2 appearance="base" name="label" value={shortcut().label} autofocus maxLength={40} />
                      </form>
                    </Show>
                    <button
                      role="menuitem"
                      type="button"
                      class="rounded-lg px-4 py-2 text-left text-sm text-v2-state-fg-danger hover:bg-v2-background-bg-layer-04"
                      onClick={() => void removeShortcut(shortcut().key, shortcut().label)}
                    >
                      Remove from Home
                    </button>
                  </div>
                )}
              </Show>
            </div>
          </>
        )}
      </Show>
      <launcher.View />
      <Show when={pages().length > 1}>
        <div class="home-page-dots">
          <For each={pages()}>
            {(_, i) => (
              <button
                type="button"
                aria-label={`Page ${i() + 1}`}
                aria-current={i() === page() ? "page" : undefined}
                onClick={() => goto(i())}
              />
            )}
          </For>
        </div>
      </Show>
      {/* The primary action, pinned to the BOTTOM — the same screen position as a chat's composer,
          so the click-to-create transition into the new chat doesn't jump (owner call 2026-07-14). */}
      <div class="home-command">
        <NewAgentBar />
      </div>
    </div>
  )
}
