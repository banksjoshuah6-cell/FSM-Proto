"use client";

import { useSyncExternalStore } from "react";
import { Icon } from "@/components/icons";

// The dispatch board runs dark by default.
//
// It is the one screen somebody stares at for eight hours, usually on a big
// monitor, and a dark instrument panel is both easier on the eyes and the
// clearest way to say "this is the ops console, not a form". The rest of the
// product stays light.
//
// The choice is remembered per browser rather than guessed from the clock: a
// board that changed colour at six in the evening would be a surprise, and a
// time-based rule could not be screenshotted or tested deterministically.
//
// The attribute on the wrapper is the single source of truth, not React state.
// It is written by the inline script below before first paint and read back
// through useSyncExternalStore, which is what that hook is for — an external,
// mutable thing the component has to stay in step with. Holding it in state
// instead would mean either a flash of the wrong theme or a hydration mismatch.

const KEY = "brazely.boardTheme";

export type BoardTheme = "dark" | "light";

/**
 * Applies the saved choice before the browser paints.
 *
 * Rendered as a blocking inline script rather than an effect, because an effect
 * runs after the first paint and the board would flash dark before going light
 * for anyone who had chosen light.
 */
export function BoardThemeScript() {
  const js = `try{var t=localStorage.getItem(${JSON.stringify(KEY)});if(t==="light"||t==="dark"){document.currentScript.parentElement.setAttribute("data-theme",t)}}catch(e){}`;
  return <script dangerouslySetInnerHTML={{ __html: js }} />;
}

function subscribe(onChange: () => void): () => void {
  const board = document.querySelector("[data-board]");
  if (!board) return () => {};
  const observer = new MutationObserver(onChange);
  observer.observe(board, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

function current(): BoardTheme {
  return document.querySelector("[data-board]")?.getAttribute("data-theme") === "light" ? "light" : "dark";
}

export function BoardThemeToggle() {
  // The server always renders the dark attribute, so that is the server
  // snapshot; the script may already have changed it by the time this hydrates.
  const theme = useSyncExternalStore(subscribe, current, () => "dark" as BoardTheme);
  const next: BoardTheme = theme === "dark" ? "light" : "dark";

  return (
    <button
      type="button"
      onClick={() => {
        document.querySelector("[data-board]")?.setAttribute("data-theme", next);
        try {
          window.localStorage.setItem(KEY, next);
        } catch {
          // Private browsing with storage blocked: the board still switches,
          // it just will not be remembered.
        }
      }}
      className="btn btn-secondary"
      aria-pressed={theme === "dark"}
      title={next === "dark" ? "Use the dark board" : "Use the light board"}
    >
      <Icon name={theme === "dark" ? "sun" : "moon"} size={14} />
      {theme === "dark" ? "Light board" : "Dark board"}
    </button>
  );
}
