import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

const TABBABLE = "button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]";
/** Shared non-modal popup geometry and dismissal for all compact controls. */
export function usePopover({
  width = 240,
  height = 370,
  placement = "top",
}: { width?: number; /** At most; less where there is no room. */ height?: number; placement?: "top" | "bottom" } = {}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // Placed on screen. Until then the panel is hidden, and focus() on it or in it does nothing.
  const [placed, setPlaced] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({
    position: "fixed",
    visibility: "hidden",
  });
  function close(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }
  useLayoutEffect(() => {
    if (!open) return setPlaced(false);
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const popupWidth = Math.min(width, innerWidth - 24);
      const above = rect.top - 12,
        below = innerHeight - rect.bottom - 12;
      const top =
        placement === "top"
          ? above >= 180 || above > below
          : below < 180 && above > below;
      setStyle({
        position: "fixed",
        width: popupWidth,
        left: Math.max(12, Math.min(rect.left, innerWidth - popupWidth - 12)),
        ...(top
          ? {
              bottom: innerHeight - rect.top + 7,
              maxHeight: Math.max(80, Math.min(height, above - 7)),
            }
          : {
              top: rect.bottom + 7,
              maxHeight: Math.max(80, Math.min(height, below - 7)),
            }),
      });
    };
    place();
    setPlaced(true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, width, placement]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        !trigger.current?.contains(event.target as Node) &&
        !panel.current?.contains(event.target as Node)
      )
        close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      } else if (event.key === "Tab" && panel.current?.contains(event.target as Node)) {
        // The panel sits at the end of the page, so Tab out of it would leave the page. Leaving it goes back
        // to the button: Shift+Tab stops there, Tab goes on to whatever follows the button.
        const stops = [...panel.current.querySelectorAll<HTMLElement>(TABBABLE)].filter((element) => element.tabIndex >= 0);
        const leaving = event.shiftKey
          ? event.target === panel.current || event.target === stops[0] || !stops.length
          : event.target === stops.at(-1) || !stops.length;
        if (!leaving) return;
        if (event.shiftKey) event.preventDefault();
        close(true);
      }
    };
    const focus = (event: FocusEvent) => {
      if (
        !trigger.current?.contains(event.target as Node) &&
        !panel.current?.contains(event.target as Node)
      )
        close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    document.addEventListener("focusin", focus);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("focusin", focus);
    };
  }, [open]);
  /** True once the open panel is on screen: the moment to move focus into it. */
  const shown = open && placed;
  return { trigger, panel, open, setOpen, close, style, shown };
}
