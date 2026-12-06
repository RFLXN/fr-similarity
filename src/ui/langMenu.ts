// Language picker in the top bar: a button that opens a styled listbox (the native <select>
// popup cannot be themed). Keyboard: ↑/↓ open and move, Home/End, Enter/Space pick, Esc/Tab close.

import { LOCALES, Locale, locale, setLocale } from "../i18n";
import { icon } from "./icons";
import { esc } from "./views";

/** Wires #lang-btn / #lang-cur / #lang-list. Returns a re-render function for locale changes. */
export function initLangMenu(): () => void {
  const btn = document.getElementById("lang-btn") as HTMLButtonElement;
  const cur = document.getElementById("lang-cur")!;
  const list = document.getElementById("lang-list")!;
  const box = btn.parentElement!;
  const codes = Object.keys(LOCALES) as Locale[];
  let active = 0;

  const isOpen = () => btn.getAttribute("aria-expanded") === "true";

  function render() {
    cur.textContent = LOCALES[locale()].name;
    list.innerHTML = codes.map((l) =>
      `<li role="option" id="lang-opt-${l}" data-locale="${l}" lang="${l}" aria-selected="${l === locale()}">`
      + `<span class="ic chk">${icon("check")}</span><span class="nm">${esc(LOCALES[l].name)}</span><span class="code">${l.toUpperCase()}</span></li>`).join("");
    setActive(active);
  }

  function setActive(i: number) {
    active = (i + codes.length) % codes.length;
    list.querySelectorAll("li").forEach((li, k) => li.classList.toggle("active", k === active));
    list.setAttribute("aria-activedescendant", `lang-opt-${codes[active]}`);
  }

  function open() {
    active = Math.max(0, codes.indexOf(locale()));
    render();
    btn.setAttribute("aria-expanded", "true");
    list.classList.add("open");
    list.focus();
  }

  function close(focusButton = true) {
    if (!isOpen()) return;
    btn.setAttribute("aria-expanded", "false");
    list.classList.remove("open");
    if (focusButton) btn.focus();
  }

  function pick(l: Locale) {
    close();
    if (l !== locale()) setLocale(l, true);
  }

  btn.addEventListener("click", () => (isOpen() ? close() : open()));
  btn.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); open(); }
  });
  list.addEventListener("click", (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>("li[data-locale]");
    if (li) pick(li.dataset.locale as Locale);
  });
  list.addEventListener("pointermove", (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>("li[data-locale]");
    if (li) setActive(codes.indexOf(li.dataset.locale as Locale));
  });
  list.addEventListener("keydown", (e) => {
    switch (e.key) {
      case "ArrowDown": setActive(active + 1); break;
      case "ArrowUp": setActive(active - 1); break;
      case "Home": setActive(0); break;
      case "End": setActive(codes.length - 1); break;
      case "Enter": case " ": pick(codes[active]); break;
      case "Escape": close(); break;
      case "Tab": close(false); return; // let focus move on
      default: return;
    }
    e.preventDefault();
  });
  // Close when the pointer or focus leaves the menu.
  document.addEventListener("pointerdown", (e) => { if (isOpen() && !box.contains(e.target as Node)) close(false); });
  list.addEventListener("focusout", (e) => { if (isOpen() && !box.contains(e.relatedTarget as Node)) close(false); });

  render();
  return render;
}
