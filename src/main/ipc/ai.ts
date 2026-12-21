import { ipcMain } from "electron";
import { IPC } from "@shared/ipc";
import type { AiConfig } from "@shared/types";
import {
  aiPing,
  aiListModels,
  aiProviderInfo,
  searchLibrary,
  setAiConfig,
  summarizeLibrary,
} from "../../core/api/ai";

/** The AI layer's surface (hibiki.ai): the settings page configures it here, the library
 *  summary and natural-language search run here - see core/api/ai.ts. */
export function registerAiHandlers(): void {
  ipcMain.handle(IPC.aiConfigure, (_e, config: AiConfig) => {
    setAiConfig(config);
  });
  ipcMain.handle(IPC.aiInfo, () => aiProviderInfo());
  ipcMain.handle(IPC.aiPing, () => aiPing());
  ipcMain.handle(IPC.aiModels, () => aiListModels());
  ipcMain.handle(IPC.aiSummarizeLibrary, (_e, question?: string) => summarizeLibrary(question));
  ipcMain.handle(IPC.aiSearchLibrary, (_e, query: string) => searchLibrary(query));
}
