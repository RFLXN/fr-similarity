// Light/dark theme. The first visit starts from the OS setting; from then on the theme is a
// saved choice (localStorage) and no longer follows the OS. The CSS reads :root[data-theme]
// through color-scheme + light-dark(), so switching is just an attribute change.
// index.html picks and saves the initial theme inline before first paint (keep STORAGE_KEY in sync there).

export type Theme = "light" | "dark";

export const THEMES: Theme[] = ["light", "dark"];
const STORAGE_KEY = "squig-similar.theme";
const listeners = new Set<() => void>();

function systemTheme(): Theme {
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function saved(): Theme | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "light" || v === "dark") return v;
  } catch { /* storage may be blocked */ }
  return null;
}

function save(v: Theme) {
  try { localStorage.setItem(STORAGE_KEY, v); } catch { /* storage blocked: the choice lasts for this page only */ }
}

let current: Theme = saved() ?? systemTheme();

/** The theme shown right now. */
export function theme(): Theme { return current; }

type ViewTransitionDoc = Document & { startViewTransition?: (update: () => void) => { ready: Promise<void> } };

/**
 * Switch the theme. With the View Transitions API the new theme spreads as a circle from `from`
 * (the button that was clicked); elsewhere the colours cross-fade. Reduced motion: instant.
 */
export function setTheme(v: Theme, from?: { x: number; y: number }) {
  if (v === current) return;
  const root = document.documentElement;
  const apply = () => {
    current = v;
    save(v);
    root.dataset.theme = v;
    listeners.forEach((f) => f());
  };
  if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return apply();

  const doc = document as ViewTransitionDoc;
  if (!doc.startViewTransition) {
    root.classList.add("theme-fade");
    apply();
    window.setTimeout(() => root.classList.remove("theme-fade"), 450);
    return;
  }
  const x = from?.x ?? innerWidth / 2, y = from?.y ?? 0;
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  doc.startViewTransition(apply).ready.then(() => {
    root.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 550, easing: "cubic-bezier(.4,0,.2,1)", pseudoElement: "::view-transition-new(root)" },
    );
  }).catch(() => { /* transition skipped: the theme is already applied */ });
}

/** Called after the user switches the theme. */
export function onThemeChange(f: () => void) { listeners.add(f); return () => listeners.delete(f); }

// First visit (or the inline script could not save): fix the OS-derived theme as the saved choice.
if (!saved()) save(current);
document.documentElement.dataset.theme = current;
