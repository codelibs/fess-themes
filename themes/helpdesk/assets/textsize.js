// SPDX-License-Identifier: Apache-2.0
// The text-size control of the header (small / standard / large).
//
// The size is the root font-size as a percentage (styles.css, html[data-text-size]) and the
// stylesheet sizes everything in rem, so one choice scales the whole page without CSS zoom and
// without breaking the browser's own text zoom. The choice is kept in localStorage; where
// storage is blocked the control still works for the page's lifetime.

export const STORAGE_KEY = "hd.textSize";
export const SIZES = ["s", "m", "l"];
export const DEFAULT_SIZE = "m";

/** The saved size, or the standard one when none is saved or storage is blocked. */
export function load() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return SIZES.includes(v) ? v : DEFAULT_SIZE;
  } catch {
    return DEFAULT_SIZE;
  }
}

/** Remember a size. Returns false when storage refused it. */
export function save(size) {
  try {
    localStorage.setItem(STORAGE_KEY, size);
    return true;
  } catch {
    return false;
  }
}

/** Show a size: the root attribute and the pressed state of the buttons. */
export function apply(size, root = document) {
  const value = SIZES.includes(size) ? size : DEFAULT_SIZE;
  const html = root.documentElement || document.documentElement;
  if (value === DEFAULT_SIZE) html.removeAttribute("data-text-size");
  else html.setAttribute("data-text-size", value);
  root.querySelectorAll("[data-text-size]").forEach(btn => {
    if (btn.tagName === "BUTTON") btn.setAttribute("aria-pressed", btn.dataset.textSize === value ? "true" : "false");
  });
  return value;
}

/** Wire the header buttons. Safe to call once per page. */
export function init() {
  apply(load());
  const group = document.getElementById("textsize");
  if (!group || group.dataset.wired) return;
  group.dataset.wired = "1";
  group.addEventListener("click", ev => {
    const btn = ev.target.closest("button[data-text-size]");
    if (!btn) return;
    save(btn.dataset.textSize);
    apply(btn.dataset.textSize);
  });
}
