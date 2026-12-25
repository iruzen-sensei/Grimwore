// Liquid glass, as a surface: the recipe from HM-dev3/liquid-glass's CSS mode (.lg-surface),
// kept in globals.css as `.liquid-glass` - frost, specular rim, hairline, and the chromatic
// fringe the study's shader gets from dispersion. A thin wrapper so panels can take it as a
// component; for one-off chips the class alone is fine.
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export function GlassSurface({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("liquid-glass", className)} {...rest}>
      {children}
    </div>
  );
}
