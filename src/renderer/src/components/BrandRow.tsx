// The Settings > Appearance row that rebrands the app's own chrome: the name it calls itself and
// the logo beside it, both from its user and both reversible (the built-ins are one Reset away).
// The Android launcher's own icon and label cannot be rewritten by any running app - what this
// changes is everything the app itself draws.
import { useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import { useTranslation } from "react-i18next";
import { ImagePlus, RotateCcw } from "lucide-react";
import { brandingStore } from "@/stores/brandingStore";
import { ImageCropper } from "@/components/ImageCropper";
import { BRAND_NAME } from "@shared/brand";
import appIcon from "@/assets/app-icon.png";

/** The longest a name can be before it stops fitting anywhere sensible. */
const MAX_NAME_LENGTH = 24;
/** The size the framed logo comes back from ImageCropper at (a WebP data URL) - far above the
 * biggest size a logo is ever drawn (the onboarding screen's 72px), small enough not to bloat
 * the settings storage. */
const LOGO_SIZE_PX = 256;

export function BrandRow() {
  const { t } = useTranslation();
  const brandName = brandingStore((s) => s.brandName);
  const brandLogo = brandingStore((s) => s.brandLogo);
  const setBrand = brandingStore((s) => s.setBrand);
  const fileRef = useRef<HTMLInputElement>(null);
  // The picked picture waiting in ImageCropper to be framed - the same flow the profile
  // picture uses, so a logo is framed by hand rather than whatever the file's own crop is.
  // A GIF skips it, framing would stop its animation.
  const [cropping, setCropping] = useState<string | null>(null);

  return (
    <div className="flex items-center justify-between gap-3">
      <AnimatePresence>
        {cropping && <ImageCropper src={cropping} size={LOGO_SIZE_PX} onCancel={() => setCropping(null)} onDone={(dataUrl) => { setBrand({ logo: dataUrl }); setCropping(null); }} />}
      </AnimatePresence>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-text">{t("settings.appearance.brand")}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">{t("settings.appearance.brandHint")}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            value={brandName ?? ""}
            placeholder={BRAND_NAME}
            maxLength={MAX_NAME_LENGTH}
            onChange={(event) => setBrand({ name: event.target.value.trim() ? event.target.value : null })}
            className="h-9 w-44 rounded-lg bg-text/[.06] px-3 text-sm text-text outline-none ring-1 ring-transparent transition-shadow focus:ring-accent/50"
            aria-label={t("settings.appearance.brandName")}
          />
          <label
            className="flex h-9 cursor-pointer items-center gap-2 rounded-lg bg-text/[.06] px-3.5 text-sm font-semibold text-muted transition-colors hover:bg-text/[.1] hover:text-text"
            title={t("settings.appearance.brandLogo")}
          >
            <img src={brandLogo ?? appIcon} alt="" className="h-5 w-5 rounded-[5px] object-cover" />
            <ImagePlus className="h-4 w-4" strokeWidth={2} />
            <span className="sr-only">{t("settings.appearance.brandLogo")}</span>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                // A data: URL, not a blob: one - the page's CSP lets images load only from the former.
                const reader = new FileReader();
                reader.onload = () => {
                  const dataUrl = typeof reader.result === "string" ? reader.result : null;
                  if (!dataUrl) return;
                  if (file.type === "image/gif") setBrand({ logo: dataUrl });
                  else setCropping(dataUrl);
                };
                reader.readAsDataURL(file);
              }}
            />
          </label>
          {(brandName !== null || brandLogo !== null) && (
            <button
              onClick={() => setBrand({ name: null, logo: null })}
              className="flex h-9 items-center gap-2 rounded-lg bg-text/[.06] px-3.5 text-sm font-semibold text-muted transition-colors hover:bg-text/[.1] hover:text-text"
              title={t("settings.appearance.brandReset")}
            >
              <RotateCcw className="h-4 w-4" strokeWidth={2} />
              {t("settings.appearance.brandReset")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
