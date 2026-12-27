import { useRef, type CSSProperties, type ReactNode } from "react";
import { edgeFadeStyle, useScrollEdges } from "@/lib/scrollEdges";

/**
 * A row the thumb scrolls sideways, with its clipped ends faded so the overflow is visible.
 * For rows rendered inside components that cannot call the hook directly.
 */
export function ScrollRow({ className, style, children }: { className?: string; style?: CSSProperties; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const edges = useScrollEdges(ref);
  return <div ref={ref} className={className} style={{ ...style, ...edgeFadeStyle(edges) }}>{children}</div>;
}
