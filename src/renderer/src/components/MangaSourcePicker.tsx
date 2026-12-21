import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { hibiki } from "@/lib/hibiki";
import { sourcesOfKind } from "@/lib/sourceKind";
import { useUiStore } from "@/stores/uiStore";
import { SelectDropdown } from "@/components/SelectDropdown";

/** The manga section's source switcher - the same "which source am I browsing" control the anime
 *  pages reach through their own surfaces (the sources screen's highlight, the home page's
 *  context), as one dropdown on the section's own two screens. Only ever lists manga sources,
 *  and only ever writes the manga pick: a fresh install with one manga source shows it selected
 *  by name, and a second one is a two-tap switch with no trip to the sources screen. */
export function MangaSourcePicker({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const sources = useQuery({ queryKey: ["sources"], queryFn: () => hibiki.sources.list() });
  const activeMangaSourceId = useUiStore((s) => s.activeMangaSourceId);
  const setActiveMangaSourceId = useUiStore((s) => s.setActiveMangaSourceId);
  const mangaSources = sourcesOfKind(sources.data, "manga");
  if (mangaSources.length < 2) return null;
  const selected = mangaSources.find((s) => s.id === activeMangaSourceId)?.id ?? mangaSources[0].id;
  return (
    <div className={compact ? "" : "mb-4"}>
      <SelectDropdown
        options={mangaSources.map((s) => ({ id: s.id, label: s.name }))}
        value={selected}
        onChange={setActiveMangaSourceId}
        placeholder={t("manga.pickSource")}
        className="w-full sm:w-64"
      />
    </div>
  );
}
