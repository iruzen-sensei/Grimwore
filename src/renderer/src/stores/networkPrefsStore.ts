import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { DohProvider } from "@shared/types";

/** How often Home asks the source again instead of drawing the rows saved last time. */
export type HomeRefreshMode = "launch" | "day" | "3days" | "manual";
/** How far ahead of the playhead the player downloads. */
export type BufferMode = "low" | "normal" | "high";

export const BUFFER_SECONDS: Record<BufferMode, number> = { low: 20, normal: 40, high: 90 };
/** On mobile data or with data saver on (connectionQuality.playerBufferSeconds): what isn't watched
 * after an episode is left is downloaded for nothing, and that costs most there. "high" is a choice
 * made for a shaky line, so it stays. */
export const LIGHT_BUFFER_SECONDS: Record<BufferMode, number> = { low: 10, normal: 15, high: 90 };

interface NetworkPrefsState {
  homeRefresh: HomeRefreshMode;
  bufferMode: BufferMode;
  /** Phone only: on mobile data, ask before an episode download starts. */
  wifiOnlyDownloads: boolean;
  /** Phone only: on mobile data, don't start the next episode by itself. */
  wifiOnlyAutoplay: boolean;
  /** Episode downloads running at once, 1-4. */
  maxDownloads: number;
  /** Connections one download fetches its pieces over (HLS segments, manga pages, MP4 chunks), 1-8. */
  connectionsPerDownload: number;
  /** How long one source request may take, in seconds. */
  requestTimeoutSeconds: number;
  /** Desktop only. */
  proxy: string;
  /** Desktop only. */
  doh: DohProvider;
  /** On: nothing but the source servers themselves is ever contacted - AniSkip and Stremio's
   * public catalogs stop being asked for skip buttons and title logos. */
  disableThirdPartyMetadata: boolean;
  setDisableThirdPartyMetadata: (enabled: boolean) => void;
  setMaxDownloads: (count: number) => void;
  setConnectionsPerDownload: (count: number) => void;
  setRequestTimeoutSeconds: (seconds: number) => void;
  setProxy: (proxy: string) => void;
  setDoh: (doh: DohProvider) => void;
  setHomeRefresh: (mode: HomeRefreshMode) => void;
  setBufferMode: (mode: BufferMode) => void;
  setWifiOnlyDownloads: (enabled: boolean) => void;
  setWifiOnlyAutoplay: (enabled: boolean) => void;
}

export const useNetworkPrefsStore = create<NetworkPrefsState>()(
  persist(
    (set) => ({
      homeRefresh: "3days",
      bufferMode: "normal",
      wifiOnlyDownloads: false,
      wifiOnlyAutoplay: false,
      maxDownloads: 2,
      connectionsPerDownload: 4,
      requestTimeoutSeconds: 25,
      proxy: "",
      doh: "off",
      disableThirdPartyMetadata: false,
      setMaxDownloads: (maxDownloads) => set({ maxDownloads }),
      setConnectionsPerDownload: (connectionsPerDownload) => set({ connectionsPerDownload }),
      setRequestTimeoutSeconds: (requestTimeoutSeconds) => set({ requestTimeoutSeconds }),
      setProxy: (proxy) => set({ proxy: proxy.trim() }),
      setDoh: (doh) => set({ doh }),
      setDisableThirdPartyMetadata: (disableThirdPartyMetadata) => set({ disableThirdPartyMetadata }),
      setHomeRefresh: (homeRefresh) => set({ homeRefresh }),
      setBufferMode: (bufferMode) => set({ bufferMode }),
      setWifiOnlyDownloads: (wifiOnlyDownloads) => set({ wifiOnlyDownloads }),
      setWifiOnlyAutoplay: (wifiOnlyAutoplay) => set({ wifiOnlyAutoplay }),
    }),
    { name: "hibiki-network-prefs" },
  ),
);
