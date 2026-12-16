import { useLayoutEffect, useRef, type RefObject } from "react";

// Список внутри поповера или окна должен первым получить Esc и Tab.
const layers: HTMLElement[] = [];
const focusable = 'button:enabled, input:enabled:not([type=hidden]), textarea:enabled, select:enabled, a[href], [tabindex="0"]';

function targets(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(focusable)].filter((el) =>
    el.tabIndex >= 0 && !el.closest("[hidden],[inert]") && getComputedStyle(el).display !== "none");
}

export function useOverlay(root: RefObject<HTMLElement>, close: () => void, anchor?: RefObject<HTMLElement>, ownControls = false) {
  const dismiss = useRef(close);
  const previous = useRef(document.activeElement);
  useLayoutEffect(() => { dismiss.current = close; });
  useLayoutEffect(() => {
    const node = root.current!;
    const trigger = anchor?.current ?? (previous.current?.isConnected ? previous.current : document.activeElement);
    const top = () => layers.at(-1) === node;
    const underneath = layers.at(-1);
    const hide = !anchor && underneath && !underneath.contains(node);
    layers.push(node);
    const overflow = document.body.style.overflow;
    if (!anchor && !ownControls) document.body.style.overflow = "hidden";

    function focus() {
      if (!anchor) {
        const field = targets(node).find((el) => el.matches("input, textarea, select"));
        (field ?? node).focus({ preventScroll: true });
        return;
      }
      const current = node.querySelector<HTMLElement>('[aria-selected="true"]:enabled');
      (current ?? targets(node)[0] ?? node).focus({ preventScroll: true });
      current?.scrollIntoView?.({ block: "nearest" });
    }
    function key(e: KeyboardEvent) {
      if (!top() || e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismiss.current();
      } else if (e.key === "Tab" && !ownControls) {
        const items = targets(node);
        const index = items.findIndex((el) => el === document.activeElement);
        if (index === -1 || (e.shiftKey ? index === 0 : index === items.length - 1)) {
          e.preventDefault();
          (items[e.shiftKey ? items.length - 1 : 0] ?? node).focus();
        }
      }
    }
    function outside(e: Event) {
      if (!top() || node.contains(e.target as Node)) return;
      if (!anchor) {
        if (!ownControls && !(e.target as Element).closest('[aria-modal="true"], .cmd-palette')) focus();
      } else if (!anchor.current?.contains(e.target as Node)) dismiss.current();
    }

    if (!ownControls && !node.contains(document.activeElement)) focus();
    if (hide) underneath.setAttribute("aria-hidden", "true");
    window.addEventListener("keydown", key);
    document.addEventListener("focusin", outside);
    if (anchor) document.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("keydown", key);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("pointerdown", outside);
      const restore = top();
      layers.splice(layers.indexOf(node), 1);
      if (hide) underneath.removeAttribute("aria-hidden");
      if (!anchor && !ownControls) document.body.style.overflow = overflow;
      if (!ownControls && restore && trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [root, anchor, ownControls]);
}
