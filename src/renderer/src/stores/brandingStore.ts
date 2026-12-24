import { create } from "zustand";
import { persist } from "zustand/middleware";

// The app's own name and logo, as its user wants to see them - picked once in Settings >
// Appearance and applied everywhere the app draws its own chrome (the title bar's icon, the
// onboarding screen, the window's title). Two honest limits live where they're shown, not here:
// Android's launcher icon and label come from the installed package, which no app may rewrite
// while it runs, and the desktop window icon is the executable's own.
//
// The logo is kept as a data URL: it travels with the settings (localStorage on the phone, the
// profile dir on the desktop), needs no file to keep existing beside it, and is downscaled at
// pick time (256px, see the Settings picker) so a phone photo doesn't bloat storage - the picker
// refuses anything bigger than that after scaling.
interface BrandingState {
  /** Null: the built-in "hibiki" name. */
  brandName: string | null;
  /** Null: the built-in icon. A data URL (image/*) otherwise. */
  brandLogo: string | null;
  setBrand: (brand: { name?: string | null; logo?: string | null }) => void;
}

export const brandingStore = create<BrandingState>()(
  persist(
    (set) => ({
      brandName: null,
      brandLogo: null,
      setBrand: ({ name, logo }) => set((state) => ({
        brandName: name !== undefined ? name : state.brandName,
        brandLogo: logo !== undefined ? logo : state.brandLogo,
      })),
    }),
    { name: "hibiki-branding" },
  ),
);

/** The name to draw where the app's own name goes. */
export function brandAppName(fallback = "hibiki"): string {
  const name = brandingStore.getState().brandName?.trim();
  return name ? name : fallback;
}
