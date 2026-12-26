// The refraction half of the liquid glass (HM-dev3/liquid-glass's optics, the DOM-expressible
// subset of them): an SVG displacement map that bends the backdrop itself - the difference
// between glass and a layer of blur. globals.css references it by name inside
// `backdrop-filter: url(#...)`; the plain blur/saturate declarations ahead of it double as the
// fallback wherever a url() filter does not resolve. Mounted once in the root layout, exactly
// like JellyGooDefs.
export const GLASS_DISTORTION_FILTER_ID = "hibiki-glass-distortion";

export function GlassDefs() {
  return (
    <svg width="0" height="0" className="pointer-events-none absolute" aria-hidden="true">
      <defs>
        {/* Low-frequency fractal noise, smoothed, then used as a displacement map: the
            backdrop bends along slow bands, the way it would behind a thick wavy lens -
            not shivering, and not merely blurred. The ~32px scale is the lens strength;
            much more reads as water, none reads as blur. */}
        <filter id={GLASS_DISTORTION_FILTER_ID} x="-20%" y="-20%" width="140%" height="140%">
          <feTurbulence type="fractalNoise" baseFrequency="0.008 0.012" numOctaves="2" seed="92" result="noise" />
          <feGaussianBlur in="noise" stdDeviation="3" result="lens" />
          <feDisplacementMap in="SourceGraphic" in2="lens" scale="32" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
    </svg>
  );
}
