/** Wo Tasten schon etwas bedeuten: beim Tippen, in einer Auswahl und in einem Dialog */
const TYPING =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog, [role="dialog"], [role="textbox"], [role="combobox"], [role="listbox"], [role="option"], [role="menu"]';
/** Alles, was jemand bedient: Dort gehört Enter dem Element selbst */
const CONTROL = `${TYPING}, button, a[href], summary, [role="button"], [role="tab"]`;

const within = (e: KeyboardEvent, selector: string) => e.target instanceof Element && !!e.target.closest(selector);

/** Eine offene Rückfrage geht vor, auch wenn der Fokus gerade auf nichts liegt */
const asking = () => !!document.querySelector("dialog[open]");

/** Einzelne Tasten als Kürzel (Ziffern, Pfeile) gelten nicht, solange jemand tippt, wählt oder gefragt wird */
export const isTyping = (e: KeyboardEvent) => e.isComposing || asking() || within(e, TYPING);

/**
 * Ob Enter ein Formular absenden darf, das gerade nicht den Fokus haben muss: aus seinen einzeiligen Feldern und
 * Auswahlen, oder wenn der Fokus auf keinem Bedienelement liegt. Überall sonst gehört die Taste dem Element
 */
export function mayEnterSubmit(e: KeyboardEvent, form: HTMLFormElement): boolean {
  if (e.isComposing || e.defaultPrevented || asking()) return false;
  if (!within(e, CONTROL)) return true;
  return form.contains(e.target as Element) && (e.target as Element).matches("input, select");
}
