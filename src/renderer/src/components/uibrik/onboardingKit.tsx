"use client";

// The pieces of UIBrik's shared onboarding kit (uibrik.com/r/interest-picker.json ships it beside
// the picker) that InterestPicker needs, ported to this app's tokens: the onboarding surface
// variables become this app's tone-on-tone wells, everything else is the library's own.
import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ComponentProps,
  type ReactNode,
} from "react";
import { AnimatePresence, LayoutGroupContext, motion } from "motion/react";
import { cn } from "@/lib/cn";

export const EASE = [0.16, 1, 0.3, 1] as const;
/** For layout moves: eased in and out, so it arrives on time without a creeping tail. */
export const GLIDE = [0.45, 0, 0.2, 1] as const;
export const SPRING = { type: "spring", duration: 0.5, bounce: 0.12 } as const;

/**
 * AnimatePresence that doesn't make the surrounding LayoutGroup re-measure when
 * its exits finish. That re-measure restarts any shared-layout move in flight
 * from where it is, with a fresh ease, so a pill stalls and then catches up.
 * Use it for every fade that isn't itself a layout change.
 */
export function Presence(props: ComponentProps<typeof AnimatePresence>) {
  const group = useContext(LayoutGroupContext);
  const quiet = useMemo(() => ({ ...group, forceRender: undefined }), [group]);
  return (
    <LayoutGroupContext.Provider value={quiet}>
      <AnimatePresence {...props} />
    </LayoutGroupContext.Provider>
  );
}

/** Tint, panel and well tones as variables, so nested parts can reach them. */
export const SURFACE = "[--ob-well:rgb(var(--color-text)/0.05)] [--ob-well-hover:rgb(var(--color-text)/0.09)] [--ob-panel:transparent]";

export const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-text/40 dark:focus-visible:ring-neutral-500";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "quiet";
};

export function Button({
  variant = "primary",
  className,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full px-4 text-[13px] font-medium whitespace-nowrap transition-[background-color,color,opacity] duration-150 disabled:cursor-not-allowed",
        variant === "primary"
          ? "bg-text text-bg hover:bg-text/85 disabled:bg-text/15 disabled:text-text/40"
          : "text-text/60 hover:bg-text/[.06] hover:text-text disabled:opacity-40",
        FOCUS,
        className,
      )}
      {...props}
    />
  );
}

/** Eases to its content's height instead of snapping, without scaling anything. */
export function AutoHeight({
  children,
  duration = 0.42,
  ease = EASE,
  className,
}: {
  children: ReactNode;
  duration?: number;
  ease?: readonly [number, number, number, number];
  className?: string;
}) {
  const inner = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | "auto">("auto");
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <motion.div
      initial={false}
      animate={{ height: h }}
      transition={{ duration, ease }}
      className={cn("relative", className)}
    >
      <div ref={inner} className="flow-root">
        {children}
      </div>
    </motion.div>
  );
}

/** Digits that roll up or down to a new count. */
export function Count({ value, reduce }: { value: number; reduce: boolean }) {
  const [last, setLast] = useState(value);
  const [dir, setDir] = useState(1);
  if (last !== value) {
    setDir(value > last ? 1 : -1);
    setLast(value);
  }
  return (
    <span className="relative inline-grid overflow-clip tabular-nums">
      <Presence mode="popLayout" initial={false} custom={dir}>
        <motion.span
          key={value}
          custom={dir}
          variants={{
            enter: (d: number) => ({
              y: reduce ? 0 : `${d * 70}%`,
              opacity: 0,
            }),
            center: { y: 0, opacity: 1 },
            leave: (d: number) => ({
              y: reduce ? 0 : `${d * -70}%`,
              opacity: 0,
            }),
          }}
          initial="enter"
          animate="center"
          exit="leave"
          transition={{ duration: reduce ? 0.1 : 0.32, ease: EASE }}
        >
          {value}
        </motion.span>
      </Presence>
    </span>
  );
}
