// The AI layer's persisted settings, mirroring networkPrefsStore + networkSync: the renderer
// owns them, zustand persists them across restarts, and every change is handed to the host
// (hibiki.ai.configure) so main/Android apply it. The API key lives here only in the renderer's
// own persisted storage and in the host process's memory - it is never written back out through
// info(), so a reopened settings page shows the key as blank until re-entered (the hint says so)
// rather than the field silently forgetting it, which is what the first version did by wiping it
// on every blur.
import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface AiPrefsState {
  baseUrl: string;
  apiKey: string;
  model: string;
  setBaseUrl: (url: string) => void;
  setApiKey: (key: string) => void;
  setModel: (model: string) => void;
}

export const useAiPrefsStore = create<AiPrefsState>()(
  persist(
    (set) => ({
      baseUrl: "",
      apiKey: "",
      model: "",
      setBaseUrl: (baseUrl) => set({ baseUrl: baseUrl.trim().replace(/\/+$/, "") }),
      setApiKey: (apiKey) => set({ apiKey: apiKey.trim() }),
      setModel: (model) => set({ model: model.trim() }),
    }),
    { name: "hibiki-ai" },
  ),
);
