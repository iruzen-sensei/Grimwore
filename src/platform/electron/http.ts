import { fetch as undiciFetch, type Dispatcher } from "undici";
import type { HttpPort, HttpRequest, HttpResponse } from "../types";
import { headerRecord } from "./headers";
import { getBrowserUserAgent } from "./userAgent";

// Set by main/network.ts when Settings > Network asks for a proxy or DNS-over-HTTPS. undici's own
// fetch takes it; without one, Node's built-in fetch is used exactly as before.
let dispatcher: Dispatcher | null = null;

export function setHttpDispatcher(next: Dispatcher | null): void {
  dispatcher = next;
}

/** What a request with no User-Agent of its own sends: the same stripped browser string the
 *  session's windows speak (platform/electron/userAgent.ts, installed at startup) when it is
 *  available - undici's default ("node" / "undici") announces the stack to every metadata API it
 *  talks to (Stremio's catalogs, AniSkip), one of the few places this app's traffic stands out.
 *  A source that sets its own User-Agent (the extensions all do) keeps it: this only fills the
 *  gap. The fallback is a plain, common browser string for the pre-install window. */
const FALLBACK_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36";

/** Node's fetch (undici): no CORS, no cookie jar, any header allowed - the transport
 * the extension fetch host has always used. */
export const electronHttp: HttpPort = {
  async request(request: HttpRequest): Promise<HttpResponse> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (request.signal?.aborted) abort();
    request.signal?.addEventListener("abort", abort, { once: true });
    const timer = request.timeoutMs ? setTimeout(abort, request.timeoutMs) : null;
    try {
      const headers = { ...request.headers };
      if (!Object.keys(headers).some((key) => key.toLowerCase() === "user-agent")) {
        headers["User-Agent"] = getBrowserUserAgent() ?? FALLBACK_USER_AGENT;
      }
      const init = {
        method: (request.method ?? "GET").toUpperCase(),
        headers,
        body: request.body,
        redirect: request.redirect ?? "follow",
        signal: controller.signal,
      } as const;
      const response = dispatcher
        ? ((await undiciFetch(request.url, { ...init, dispatcher })) as unknown as Response)
        : await fetch(request.url, init);
      const body = await response.text();
      return { status: response.status, url: response.url || request.url, headers: headerRecord(response.headers), body };
    } finally {
      if (timer) clearTimeout(timer);
      request.signal?.removeEventListener("abort", abort);
    }
  },
};
