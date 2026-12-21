// Hands Settings > AI to the host at start and on every change, exactly the way networkSync
// does for Settings > Network: the renderer owns the settings (stores/aiPrefsStore), the host
// applies them (core/api/ai.ts's setAiConfig). The key travels only in this direction - the
// host's info() answers without it by design.
import { hibiki } from "@/lib/hibiki";
import { useAiPrefsStore } from "@/stores/aiPrefsStore";

function push(): void {
  const s = useAiPrefsStore.getState();
  void hibiki.ai?.configure({ baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.model }).catch(() => undefined);
}

export function startAiSync(): void {
  push();
  useAiPrefsStore.subscribe((state, previous) => {
    if (state.baseUrl !== previous.baseUrl || state.apiKey !== previous.apiKey || state.model !== previous.model) push();
  });
}
