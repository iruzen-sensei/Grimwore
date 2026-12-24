// The Settings > Appearance row that rebrands the app's own chrome: the name it calls itself and
// the logo beside it, both from its user and both reversible (the built-ins are one Reset away).
// The Android launcher's own icon and label cannot be rewritten by any running app - what this
// changes is everything the app itself draws.
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { ImagePlus, RotateCcw } from "lucide-react";
import { brandingStore } from "@/stores/brandingStore";
import appIcon from "@/assets/app-icon.png";

/** The longest a name can be before it stops fitting anywhere sensible. */
const MAX_NAME_LENGTH = 24;
/** The biggest a picked logo is kept at (see the canvas below) - anything larger is scaled down. */
const LOGO_TARGET_PX = 256;

/**
 * A picked image as a data URL, downscaled to `LOGO_TARGET_PX` on a canvas first: a phone photo
 * is megabytes as a data URL and would bloat the settings storage for no visible difference at
 * the sizes a logo is ever drawn (the biggest is the onboarding screen's 72px).
 */
export function readLogoAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("not a readable image"));
      image.onload = () => {
        const scale = Math.min(1, LOGO_TARGET_PX / Math.max(image.width, image.height));
        const width = Math.max(1, Math.round(image.width * scale));
        const height = Math.max(1, Math.round(image.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) {
          resolve(String(reader.result));
          return;
        }
        context.drawImage(image, 0, 0, width, height);
        resolve(canvas.toDataURL("image/png"));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function BrandRow() {
  const { t } = useTranslation();
  const brandName = brandingStore((s) => s.brandName);
  const brandLogo = brandingStore((s) => s.brandLogo);
  const setBrand = brandingStore((s) => s.setBrand);
  const fileRef = useRef<HTMLInputElement>(null);

  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-text">{t("settings.appearance.brand")}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">{t("settings.appearance.brandHint")}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            value={brandName ?? ""}
            placeholder="hibiki"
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
                void readLogoAsDataUrl(file)
                  .then((dataUrl) => setBrand({ logo: dataUrl }))
                  .catch(() => undefined);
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
