import { ipcMain } from "electron";
import { IPC } from "@shared/ipc";
import type { ChapterDownloadRequest } from "@shared/types";
import { createMangaApi } from "../../core/api/manga";
import type { ExtensionRuntime } from "../../core/extensions/runtime";

/** The manga reading surface (hibiki.manga): chapter lists and pages, read progress, chapter
 * downloads - see core/api/manga.ts. */
export function registerMangaHandlers(runtime: ExtensionRuntime): void {
  const manga = createMangaApi(runtime);
  ipcMain.handle(IPC.mangaChapters, (_e, sourceId: string, mangaId: string) => manga.chapters(sourceId, mangaId));
  ipcMain.handle(IPC.mangaPages, (_e, sourceId: string, mangaId: string, chapterId: string) => manga.pages(sourceId, mangaId, chapterId));
  ipcMain.handle(IPC.mangaProgress, (_e, sourceId: string, mangaId: string) => manga.progress(sourceId, mangaId));
  ipcMain.handle(IPC.mangaSaveProgress, (_e, sourceId: string, mangaId: string, chapterId: string, page: number, pages: number, read: boolean) =>
    manga.saveProgress(sourceId, mangaId, chapterId, page, pages, read));
  ipcMain.handle(IPC.mangaSetChapterRead, (_e, sourceId: string, mangaId: string, chapterId: string, read: boolean, pages?: number) =>
    manga.setChapterRead(sourceId, mangaId, chapterId, read, pages));
  ipcMain.handle(IPC.mangaContinueReading, (_e, limit?: number) => manga.continueReading(limit));
  ipcMain.handle(IPC.mangaRemoveMangaProgress, (_e, sourceId: string, mangaId: string) => manga.removeMangaProgress(sourceId, mangaId));
  ipcMain.handle(IPC.mangaDownloadChapter, (_e, request: ChapterDownloadRequest) => manga.downloadChapter(request));
  ipcMain.handle(IPC.mangaPauseChapter, (_e, sourceId: string, mangaId: string, chapterId: string) => manga.pauseChapter(sourceId, mangaId, chapterId));
  ipcMain.handle(IPC.mangaResumeChapter, (_e, request: ChapterDownloadRequest) => manga.resumeChapter(request));
  ipcMain.handle(IPC.mangaCancelChapter, (_e, sourceId: string, mangaId: string, chapterId: string) => manga.cancelChapter(sourceId, mangaId, chapterId));
  ipcMain.handle(IPC.mangaDownloadedChapters, (_e, sourceId?: string, mangaId?: string) => manga.downloadedChapters(sourceId, mangaId));
  ipcMain.handle(IPC.mangaActiveChapterDownloads, () => manga.activeChapterDownloads());
  ipcMain.handle(IPC.mangaRemoveChapter, (_e, sourceId: string, mangaId: string, chapterId: string) => manga.removeChapter(sourceId, mangaId, chapterId));
}
