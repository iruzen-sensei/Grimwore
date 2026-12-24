import { createWriteStream } from "node:fs";
import type { DownloadTransferPort, FetchToFileRequest } from "../types";
import { headerRecord } from "./headers";
import { APK_IMAGE_SCHEME, getApkHost } from "./apkHost";

/** Streams with Node's fetch into a write stream, as main/ipc/downloads.ts does today. A response
 * outside 2xx is an error and nothing is written.
 *
 * One URL is not a network address: a manga page from an APK source arrives as the host's proxied
 * picture URL (`hibiki-apk-image://img?s=…&u=…`, see readerPage.ts) - its headers and cookies ride
 * inside the APK host, which Node's fetch knows nothing about (the download died "fetch failed"
 * before this branch existed). Those are fetched from the host instead, exactly the way the
 * renderer's <img> gets them through the protocol handler. */
export const electronDownloadTransfer: DownloadTransferPort = {
  async fetchToFile(request: FetchToFileRequest) {
    const response = await fetchThrough(request);
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const headers = headerRecord(response.headers);
    const append = typeof request.append === "function" ? request.append({ status: response.status, headers }) : request.append;
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    const totalBytes = contentLength > 0 ? contentLength : null;

    if (request.buffered) {
      const data = new Uint8Array(await response.arrayBuffer());
      const out = createWriteStream(request.filePath, { flags: append ? "a" : "w" });
      try {
        await new Promise<void>((resolve, reject) => out.write(data, (error) => (error ? reject(error) : resolve())));
      } finally {
        await new Promise<void>((resolve) => out.end(resolve));
      }
      request.onProgress?.(data.byteLength, totalBytes);
      return { status: response.status, headers, bytesWritten: data.byteLength };
    }

    const out = createWriteStream(request.filePath, { flags: append ? "a" : "w" });
    const reader = response.body.getReader();
    let bytesWritten = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await new Promise<void>((resolve, reject) => out.write(value, (error) => (error ? reject(error) : resolve())));
        bytesWritten += value.byteLength;
        request.onProgress?.(bytesWritten, totalBytes);
      }
    } finally {
      await new Promise<void>((resolve) => out.end(resolve));
      reader.releaseLock();
    }
    return { status: response.status, headers, bytesWritten };
  },
};

/** The response a URL's bytes come from: the APK host for a proxied picture, Node fetch for
 *  everything else. Same shape either way, so the streaming above never knows the difference. */
async function fetchThrough(request: FetchToFileRequest): Promise<Response> {
  if (!request.url.startsWith(`${APK_IMAGE_SCHEME}://`)) {
    return fetch(request.url, { headers: request.headers, signal: request.signal });
  }
  const host = getApkHost();
  if (!host) throw new Error("The APK source host is not running");
  const url = new URL(request.url);
  const target =
    url.hostname === "img" ? `/image${url.search}` :
    url.hostname === "icon" ? `/icon?p=${encodeURIComponent(decodeURIComponent(url.pathname.replace(/^\//, "")))}` :
    null;
  if (!target) throw new Error(`Not an APK host image URL: ${request.url}`);
  return host.fetchRaw(target, { signal: request.signal ?? undefined });
}
