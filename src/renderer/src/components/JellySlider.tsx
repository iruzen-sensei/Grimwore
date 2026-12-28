// The Jelly Slider (from DesignBookmark's motion study of the same name, adapted to this app's
// React + Tailwind): a thumb that follows the pointer through a spring and stretches with its
// speed, a value bubble that rises out of it and fuses with it through an SVG goo filter, and
// a fill that reads the track. Two exports:
//
//   <JellySlider>  - self-contained: pointer drags, keyboard steps, a11y role=slider. Every
//                    plain slider in the app (volume, speed, brightness, filters) becomes this.
//   <JellyThumb>   - the visuals only (goo thumb + bubble + fill), for the video player's seek
//                    bar, whose pointer logic (scrub accumulation, the jump-back pill, mobile
//                    double-tap seek) already exists and is far too hard-won to restate here.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { clamp, keyboardValue, spring, stepSpring, type Spring } from "@/lib/jelly";

// The study's tokens: follow (the thumb chasing the pointer, no overshoot), bubble (the value
// drop rising out of the thumb, one small overshoot).
const SPRING_FOLLOW = [900, 50];
const SPRING_BUBBLE = [420, 22];
const GOO_BLUR = 8;
// The goo layer hangs this far above the slider's own box, and spans the whole 144px band the
// thumb and bubble can rise through. Positions inside it are measured from its top, so the
// thumb (28px) is centred on the 32px slider by GOO_TOP + 2, and the bubble rises from there.
const GOO_TOP = 80;
const GOO_HEIGHT = 144;

/** The goo filter that fuses thumb and bubble into one liquid shape. One <svg> host defines
 *  it app-wide (JellyGooDefs in the root layout); each instance references it by id. */
export const JELLY_GOO_FILTER_ID = "hibiki-jelly-goo";

export function JellyGooDefs() {
  return (
    <svg width="0" height="0" className="pointer-events-none absolute" aria-hidden="true">
      <filter id={JELLY_GOO_FILTER_ID} x="-50%" y="-50%" width="200%" height="200%">
        <feGaussianBlur in="SourceGraphic" stdDeviation={GOO_BLUR} result="blur" />
        <feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -10" result="goo" />
        <feComposite in="SourceGraphic" in2="goo" operator="atop" />
      </filter>
    </svg>
  );
}

/** The thumb's and bubble's visuals over one track. Exported for the player's seek bar; the
 *  interactive JellySlider below renders it too, so both look identical. */
export function JellyThumb({
  percent,
  active,
  label,
  color = "#ffffff",
  bufferedPercent,
  trackClassName,
  fillClassName,
  className,
  bare,
}: {
  /** 0..100 - where the thumb sits on the track (the value's position, not the spring's). */
  percent: number;
  /** The bubble only rises while active (a drag or a keyboard step). */
  active: boolean;
  /** What the bubble says. */
  label: string;
  /** CSS color of the fill, thumb and bubble. */
  color?: string;
  /** A buffered range as a lighter band inside the track (the player's seek bar). */
  bufferedPercent?: number;
  /** Thumbs and goo only, no track: for the dual-thumb ranges, whose fill band is drawn
   *  between the two thumbs by the caller. */
  bare?: boolean;
  trackClassName?: string;
  fillClassName?: string;
  className?: string;
}) {
  const reduced = useMemo(() => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  // The thumb chases the value through the follow spring - that lag, plus the bubble's slower
  // rise, is the whole jelly. Reduced motion collapses both to the value, nothing overshoots.
  const thumb = useRef<Spring>(spring(percent, SPRING_FOLLOW[0], reduced ? 2 * Math.sqrt(SPRING_FOLLOW[0]) : SPRING_FOLLOW[1]));
  const bubble = useRef<Spring>(spring(0, SPRING_BUBBLE[0], reduced ? 2 * Math.sqrt(SPRING_BUBBLE[0]) : SPRING_BUBBLE[1]));
  const [frame, setFrame] = useState(0);

  if (reduced) {
    thumb.current.x = percent;
    thumb.current.t = percent;
    bubble.current.t = active ? 1 : 0;
    bubble.current.x = bubble.current.t;
  } else {
    thumb.current.t = percent;
    bubble.current.t = active ? 1 : 0;
  }

  // The loop runs only while a spring is still travelling: kicked by any render that moved a
  // target, asleep once both have settled. A page of sliders must not spin 60fps forever.
  const rafRef = useRef(0);
  const runLoop = useCallback(() => {
    if (rafRef.current) return;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min((now - last) / 1000, 1 / 30);
      last = now;
      // 4 sub-steps per frame, like the study's loop: smoother integration at the same cost.
      for (let i = 0; i < 4; i++) {
        stepSpring(thumb.current, dt / 4);
        stepSpring(bubble.current, dt / 4);
      }
      const atRest = (s: Spring) => Math.abs(s.x - s.t) < 0.01 && Math.abs(s.v) < 0.01;
      setFrame((n) => (n + 1) % 1_000_000);
      if (atRest(thumb.current) && atRest(bubble.current)) {
        rafRef.current = 0;
        return;
      }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  }, []);
  useEffect(() => {
    if (reduced) return;
    runLoop();
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  });

  const thumbPct = thumb.current.x;
  const rise = bubble.current.x;
  // The thumb stretches with speed: scale along x by 1 + |v|/k, clamped, so a fast drag leaves
  // a streak and a still thumb is a perfect circle.
  const stretch = Math.min(0.35, Math.abs(thumb.current.v) / 2600);

  return (
    <div className={cn("relative h-8", className)} data-frame={frame}>
      {/* Track + fill: the fill tracks the value exactly (a lagging fill would read as a
          dropped frame); a buffered band, when given, sits under both. Skipped entirely in the
          bare variant (the dual-thumb range draws its own band between the two values). */}
      {!bare && (
      <div className={cn("absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-text/[.14]", trackClassName)}>
        {bufferedPercent !== undefined && <div className="absolute inset-y-0 left-0 bg-current opacity-20" style={{ width: `${Math.min(100, Math.max(0, bufferedPercent))}%` }} />}
        <div className={cn("absolute inset-y-0 left-0 rounded-full", fillClassName)} style={{ width: `${percent}%`, background: fillClassName ? undefined : color }} />
      </div>
      )}
      {/* The goo layer: blurred copies of the thumb and bubble re-composited atop their
          union, so the two read as one liquid mass while they overlap. It spans exactly the
          track (the filter's own region gives the blur its room) - a wider layer would move
          every `left: %` off the value's true position, and the thumb would only meet the fill
          at mid-track. */}
      <div className="pointer-events-none absolute inset-x-0" style={{ top: -GOO_TOP, height: GOO_HEIGHT, filter: `url(#${JELLY_GOO_FILTER_ID})` }}>
        <div
          className="absolute h-7 w-7 rounded-full"
          style={{ left: `${thumbPct}%`, top: GOO_TOP + 2, background: color, transform: `translate(-50%, 0) scale(${1 + stretch}, ${1 - stretch * 0.7})` }}
        />
        {rise > 0.02 && (
          <div
            className="absolute grid place-items-center rounded-full text-[11px] font-bold leading-none tabular-nums"
            style={{
              left: `${thumbPct}%`,
              top: GOO_TOP + 2 - 12 - 30 * rise,
              width: 36,
              height: 36,
              background: color,
              color: "#0b0b0f",
              transform: `translate(-50%, 0) scale(${0.35 + 0.65 * rise})`,
              opacity: Math.min(1, rise * 1.5),
            }}
          >
            {label}
          </div>
        )}
      </div>
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function JellySlider({
  value,
  min,
  max,
  step = 0,
  onChange,
  label,
  bubble,
  color = "#ffffff",
  className,
  ariaValueText,
  direction = "ltr",
  onActiveEnd,
  onDragStart,
  onDragEnd,
  bufferedPercent,
  trackClassName,
  fillClassName,
}: {
  value: number;
  min: number;
  max: number;
  /** 0 = continuous. */
  step?: number;
  onChange: (value: number) => void;
  /** The accessible name; the bubble shows `bubble` (or the value) when given. */
  label: string;
  /** Bubble text that differs from the value (a time under a scrub, a percentage). */
  bubble?: string;
  color?: string;
  className?: string;
  ariaValueText?: string;
  direction?: "ltr" | "rtl";
  /** Called once when a drag or a keyboard step settles - the "commit on release" the search
   *  filters use, so the list does not re-search on every pixel of the way there. */
  onActiveEnd?: () => void;
  /** A drag began (a pointer came down on the rail). The player's seek bar uses it to remember
   *  where the scrub started, for its jump-back pill. */
  onDragStart?: () => void;
  /** The drag ended (pointer up or cancelled). Paired with onDragStart. */
  onDragEnd?: () => void;
  /** A buffered range as a lighter band inside the track (the player's seek bar). */
  bufferedPercent?: number;
  trackClassName?: string;
  fillClassName?: string;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  // The synchronous truth of "a drag is on": the render-closure `active` cannot gate the
  // lostpointercapture cleanup (releasing capture in onPointerUp fires it too, and a stale
  // closure would run the drag-end bookkeeping twice).
  const draggingRef = useRef(false);
  const keyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const percent = max > min ? clamp(((value - min) / (max - min)) * 100, 0, 100) : 0;

  const move = useCallback(
    (clientX: number) => {
      const rail = railRef.current;
      if (!rail) return;
      // Native-slider geometry: the thumb's centre travels the rail's full width.
      const fraction = Math.max(0, Math.min(1, (clientX - rail.getBoundingClientRect().left) / rail.getBoundingClientRect().width));
      onChange(clamp(min + fraction * (max - min), min, max, step));
    },
    [min, max, step, onChange],
  );

  return (
    <div
      ref={railRef}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={ariaValueText}
      aria-orientation="horizontal"
      className={cn("relative cursor-pointer touch-none select-none rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-accent/60", className)}
      onPointerDown={(event) => {
        (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
        draggingRef.current = true;
        setActive(true);
        onDragStart?.();
        move(event.clientX);
      }}
      onPointerMove={(event) => {
        if (active) move(event.clientX);
      }}
      onPointerUp={(event) => {
        // Capture can already be gone by the time up arrives (a cancel beat it): releasing an
        // unheld pointer throws, which would eat the drag-end bookkeeping below it.
        draggingRef.current = false;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
        }
        setActive(false);
        onDragEnd?.();
        onActiveEnd?.();
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
        setActive(false);
        onDragEnd?.();
        onActiveEnd?.();
      }}
      // The browser took the gesture back (a scroll stole it, the element moved under the
      // pointer, a second finger landed): the same cleanup a cancel does, so the next drag
      // starts from a settled state instead of a stuck "active" one. Gated on the ref - the
      // pointerup path also fires this, having already done its own cleanup.
      onLostPointerCapture={() => {
        if (draggingRef.current) {
          draggingRef.current = false;
          setActive(false);
          onDragEnd?.();
          onActiveEnd?.();
        }
      }}
      onKeyDown={(event) => {
        const next = keyboardValue(value, event.key, min, max, step > 0 ? step : (max - min) / 100, direction);
        if (next !== value) {
          // Handled keys stop here: a focused slider owns its arrows, so a window-level player
          // shortcut does not also fire for the same press.
          event.preventDefault();
          event.stopPropagation();
          setActive(true);
          onChange(next);
          if (keyTimer.current) clearTimeout(keyTimer.current);
          keyTimer.current = setTimeout(() => {
            setActive(false);
            onActiveEnd?.();
          }, 900);
        }
      }}
    >
      <JellyThumb percent={percent} active={active} label={bubble ?? String(Math.round(value))} color={color} bufferedPercent={bufferedPercent} trackClassName={trackClassName} fillClassName={fillClassName} />
    </div>
  );
}
