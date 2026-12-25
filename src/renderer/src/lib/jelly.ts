// The Jelly Slider's physics: the springs from the motion study the component comes from
// (DesignBookmark's Jelly Slider), kept pure so they can be tested without a DOM.
//
// A spring is a position (x), a velocity (v) and a target (t), pulled by stiffness (k) and
// slowed by damping (c): the acceleration is -k(x - t) - c·v. What makes the jelly read as
// jelly is the PAIR of springs with different damping: the thumb follows the pointer with no
// overshoot (--spring-follow: 900 50), the value bubble rises more slowly with one small
// overshoot (--slider-bubble: 420 22), and when the pointer over-drags past an end the thumb
// snaps back from there (--slider-release: 300 14).

export interface Spring {
  x: number;
  v: number;
  t: number;
  k: number;
  c: number;
}

/** A spring at rest at `position`. */
export function spring(position: number, stiffness: number, damping: number): Spring {
  return { x: position, v: 0, t: position, k: stiffness, c: damping };
}

/** One physics step. `dt` is seconds; callers keep it under 1/30 so a dropped frame cannot
 *  explode the integration (the same clamp the study's rAF loop uses). */
export function stepSpring(s: Spring, dt: number): void {
  const clamped = Math.max(0, Math.min(1 / 30, dt));
  const acceleration = -s.k * (s.x - s.t) - s.c * s.v;
  s.v += acceleration * clamped;
  s.x += s.v * clamped;
}

/** Critically damped values for the same stiffness - what reduced-motion gets, so nothing
 *  overshoots for a person who asked motion to stop. */
export function criticallyDamped(stiffness: number, damping: number): number {
  return Math.abs(damping - 2 * Math.sqrt(stiffness)) < 1e-9 ? damping : 2 * Math.sqrt(stiffness);
}

/** The next value a keyboard step means. Mirrors <input type="range">: arrows step, Home and
 *  End jump, PageUp/PageDown take a tenth of the range. */
export function keyboardValue(value: number, key: string, min: number, max: number, step: number, direction: "ltr" | "rtl"): number {
  const forward = direction === "rtl" ? -1 : 1;
  const range = max - min;
  switch (key) {
    case "ArrowRight": case "ArrowUp": return clamp(value + step * forward, min, max);
    case "ArrowLeft": case "ArrowDown": return clamp(value - step * forward, min, max);
    case "PageUp": return value + range / 10 * forward;
    case "PageDown": return value - range / 10 * forward;
    case "Home": return direction === "rtl" ? max : min;
    case "End": return direction === "rtl" ? min : max;
    default: return value;
  }
}

/** Clamped to the range, and quantized when a step is given (a step of 0 is continuous). */
export function clamp(value: number, min: number, max: number, step = 0): number {
  const toRange = Math.max(min, Math.min(max, value));
  if (step > 0) {
    const quantized = Math.round((toRange - min) / step) * step + min;
    return Math.max(min, Math.min(max, quantized));
  }
  return toRange;
}
