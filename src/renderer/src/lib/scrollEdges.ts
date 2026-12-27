import { useEffect, useState, type CSSProperties, type RefObject } from "react";

export interface ScrollEdges {
  /** Content lies out of sight before the first item. */
  start: boolean;
  /** Content lies out of sight after the last item. */
  end: boolean;
}

/**
 * Which ends of a horizontal scroller still hold content out of sight. Kept live: it updates as the
 * row scrolls, when its box resizes, and on every render of the owner (where its children change).
 * Without this a clipped row gives no sign that it goes on - the Library's chips and the title page's
 * genres ran off the phone's edge with nothing to say so.
 */
export function useScrollEdges(ref: RefObject<HTMLElement | null>): ScrollEdges {
  const [edges, setEdges] = useState<ScrollEdges>({ start: false, end: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const next = {
        start: el.scrollLeft > 2,
        end: el.scrollWidth - el.clientWidth - el.scrollLeft > 2,
      };
      setEdges((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  });
  return edges;
}

/** A mask that fades only the ends a scroller can still scroll toward; undefined when neither is clipped. */
export function edgeFadeStyle(edges: ScrollEdges): CSSProperties | undefined {
  if (!edges.start && !edges.end) return undefined;
  const from = edges.start ? "transparent 0, #000 20px" : "#000 0";
  const to = edges.end ? "#000 calc(100% - 24px), transparent 100%" : "#000 100%";
  const mask = `linear-gradient(to right, ${from}, ${to})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}
