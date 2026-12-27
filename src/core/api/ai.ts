// The AI layer: an OpenAI-compatible chat endpoint, wherever the person points it - a paid
// cloud API, or a local Ollama/LM Studio server (free, offline, OpenAI-compatible at
// /v1 - see the settings hint). Nothing model-shaped ships inside the app: a useful assistant
// model is 2-8 GB and too weak for phone hardware to run well, so "an open source AI agent
// with an API running within the app" is delivered the honest way the platform allows - the
// app speaks the open standard to any provider, including a fully local one.
//
// The module is pure: given a config and a fetch, it answers. The settings page owns the
// config (hibiki.ai.configure from the renderer, exactly like network.configure), the main
// process holds the client, and nothing else in core needs to know a provider exists.
import type { AiConfig, AiChatMessage, AiProviderInfo } from "@shared/types";
import { getPlatform } from "../platform";
import { library, cachedAnime } from "../db/schema";
import { logger } from "../logger";

const getDb = () => getPlatform().db.get();

export const DEFAULT_AI_CONFIG: AiConfig = {
  baseUrl: "",
  apiKey: "",
  model: "",
};

let config: AiConfig = DEFAULT_AI_CONFIG;
const listeners = new Set<(config: AiConfig) => void>();

export function getAiConfig(): AiConfig {
  return config;
}

export function setAiConfig(next: Partial<AiConfig>): void {
  config = {
    ...config,
    ...next,
    baseUrl: (next.baseUrl ?? config.baseUrl).trim().replace(/\/+$/, ""),
    apiKey: (next.apiKey ?? config.apiKey).trim(),
    model: (next.model ?? config.model).trim(),
  };
  for (const listener of listeners) listener(config);
}

export function onAiConfigChange(listener: (config: AiConfig) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isAiConfigured(config: AiConfig = getAiConfig()): boolean {
  return config.baseUrl.length > 0 && config.model.length > 0;
}

// --- the provider call --------------------------------------------------------------------------

/** How long any one provider call may take. A local server that is still loading the model
 *  into memory can sit silent for tens of seconds; past this the settings page says so instead
 *  of showing "Testing…" forever (the first version had no bound at all). */
export const AI_REQUEST_TIMEOUT_MS = 30_000;

function aiTimeoutSignal(): AbortSignal {
  return AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS);
}

/** One round-trip to the provider: POST {baseUrl}/chat/completions in OpenAI's shape. Any
 *  failure is reported as a plain Error with a stable `ai.` prefix (the settings page maps
 *  those prefixes to friendly text; anything else is shown as the provider's own message,
 *  which is usually the more useful one). */
export async function aiChat(messages: AiChatMessage[], opts: { maxTokens?: number; temperature?: number } = {}): Promise<string> {
  if (!isAiConfigured()) throw new Error("ai.notConfigured");
  const url = `${config.baseUrl}/chat/completions`;
  const body = {
    model: config.model,
    messages,
    max_tokens: opts.maxTokens ?? 700,
    temperature: opts.temperature ?? 0.4,
    stream: false,
  };
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal: aiTimeoutSignal(),
    });
  } catch (error) {
    // A timeout reads as unreachable-with-a-reason; fetch's own TypeError ("fetch failed")
    // carries nothing a person can act on either way.
    const reason = error instanceof Error ? error.message : String(error);
    if (reason.includes("timed out") || (error as { name?: string })?.name === "TimeoutError") throw new Error("ai.timeout", { cause: error });
    throw new Error(`ai.unreachable: ${config.baseUrl} (${reason})`, { cause: error });
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`ai.http${response.status}: ${text.slice(0, 300) || response.statusText}`);
  }
  const json = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = json.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.length === 0) throw new Error("ai.empty");
  return content;
}

/** What the settings page shows once the endpoint answers - the model list, so the model field
 *  can be a picker over what the provider actually offers. OpenAI-compatible servers answer
 *  GET /models; one that does not is fine, the field stays free-text. */
export async function aiListModels(): Promise<string[]> {
  if (!config.baseUrl) throw new Error("ai.notConfigured");
  const response = await fetch(`${config.baseUrl}/models`, {
    headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
    signal: aiTimeoutSignal(),
  }).catch(() => {
    throw new Error(`ai.unreachable: ${config.baseUrl}`);
  });
  if (!response.ok) throw new Error(`ai.http${response.status}`);
  const json = (await response.json()) as { data?: Array<{ id?: string }> };
  return (json.data ?? []).map((m) => m.id ?? "").filter(Boolean);
}

/** A short round-trip for the settings page's "test connection" row: is the endpoint alive and
 *  the model answering. Returns the model's own words, capped - the point is that it answered. */
export async function aiPing(): Promise<string> {
  const reply = await aiChat(
    [
      { role: "system", content: "You are a connection test inside an anime/manga app. Answer with exactly: ok" },
      { role: "user", content: "ping" },
    ],
    { maxTokens: 8, temperature: 0 },
  );
  return reply.trim().slice(0, 60);
}

// --- what the AI is pointed at ------------------------------------------------------------------

export interface LibraryDigestEntry {
  title: string;
  source: string;
  category: string;
  year: number | null;
  type: string | null;
  genres: string[];
}

/** The library as a compact list the model can reason over: one line per title with the fields
 *  a question about taste or history needs. Reads `library` joined with `cachedAnime` for the
 *  card's own facts (year/type/genres) - the same data every other offline screen shows, so the
 *  AI's view of the library is exactly the app's. */
export async function libraryDigest(limit = 400): Promise<LibraryDigestEntry[]> {
  const rows = await getDb().select().from(library).all();
  const cached = await getDb().select().from(cachedAnime).all();
  const byKey = new Map(cached.map((row) => [`${row.sourceId}:${row.animeId}`, JSON.parse(row.animeJson) as { year?: number; type?: string; genres?: string[] }]));
  const entries: LibraryDigestEntry[] = [];
  for (const row of rows.slice(-limit)) {
    const facts = byKey.get(`${row.sourceId}:${row.animeId}`) ?? {};
    try {
      const card = JSON.parse(row.animeJson) as { englishName?: string; originalName?: string };
      const name = card.englishName || card.originalName || row.animeId;
      entries.push({
        title: name,
        source: row.sourceId,
        category: row.category,
        year: typeof facts.year === "number" ? facts.year : null,
        type: typeof facts.type === "string" ? facts.type : null,
        genres: Array.isArray(facts.genres) ? facts.genres.slice(0, 6) : [],
      });
    } catch (error) {
      logger.warn("ai", `library row ${row.sourceId}:${row.animeId} unreadable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return entries;
}

/** The digest as the model sees it: one title per line, "title | year | type | category | genres". */
export function digestAsPrompt(entries: LibraryDigestEntry[]): string {
  return entries
    .map((e) => `${e.title} | ${e.year ?? "?"} | ${e.type ?? "?"} | ${e.category} | ${e.genres.length ? e.genres.join(", ") : "-"}`)
    .join("\n");
}

const SUMMARIZE_SYSTEM =
  "You summarize a person's anime and manga library. You are given one title per line as " +
  "`title | year | type | category | genres`. Write in the language of the user's message. " +
  "Be concrete: name titles, counts and patterns you actually see. No invented facts, no filler, " +
  "2-4 short paragraphs at most.";

/** A natural-language summary of the library - what it's heavy on, what's half-finished, what
 *  the person evidently likes. Asked only with a configured provider; the renderer checks
 *  first so an unconfigured section never shows an error, just its empty state. */
export async function summarizeLibrary(question?: string): Promise<string> {
  const entries = await libraryDigest();
  if (entries.length === 0) throw new Error("ai.noLibrary");
  return aiChat(
    [
      { role: "system", content: SUMMARIZE_SYSTEM },
      { role: "user", content: `Library (${entries.length} titles):\n${digestAsPrompt(entries)}\n\n${question?.trim() ? `Question: ${question.trim()}` : "Summarize this library."}` },
    ],
    { maxTokens: 500 },
  );
}

const SEARCH_SYSTEM =
  "You pick titles out of the person's library that match a request. You are given the library " +
  "one title per line as `title | year | type | category | genres`. Answer with ONLY a JSON array " +
  "of objects {\"title\": string, \"why\": string}, most relevant first, at most 12 items. \"why\" is one " +
  "short sentence in the user's language. If nothing matches, answer []. No markdown, no prose " +
  "around the array.";

/** Natural-language search over the local library: "something short and funny from the 90s",
 *  "the one with the submarines". Returns the matched titles with a reason each. */
export async function searchLibrary(query: string): Promise<Array<{ title: string; why: string }>> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const entries = await libraryDigest();
  if (entries.length === 0) throw new Error("ai.noLibrary");
  const reply = await aiChat(
    [
      { role: "system", content: SEARCH_SYSTEM },
      { role: "user", content: `Library (${entries.length} titles):\n${digestAsPrompt(entries)}\n\nRequest: ${trimmed}` },
    ],
    { maxTokens: 600, temperature: 0.2 },
  );
  const start = reply.indexOf("[");
  const end = reply.lastIndexOf("]");
  if (start < 0 || end <= start) throw new Error("ai.unparsed");
  try {
    const parsed = JSON.parse(reply.slice(start, end + 1)) as Array<{ title?: string; why?: string }>;
    return parsed
      .filter((item) => typeof item.title === "string" && item.title.length > 0)
      .slice(0, 12)
      .map((item) => ({ title: item.title as string, why: typeof item.why === "string" ? item.why : "" }));
  } catch {
    throw new Error("ai.unparsed");
  }
}

/** What the UI shows about the current setup - configured, and where it points (the base URL
 *  is the one piece of the config that is not a secret and is worth showing back). */
export function aiProviderInfo(): AiProviderInfo {
  return {
    configured: isAiConfigured(),
    baseUrl: config.baseUrl,
    model: config.model,
  };
}


/** The whole AI surface as one object, the same shape on every platform: Android's bootstrap
 *  spreads it into its in-proc api, the desktop's ipc/ai.ts binds the same functions to
 *  channels. */
export function createAiApi() {
  return {
    configure: (config: AiConfig) => {
      setAiConfig(config);
      return Promise.resolve();
    },
    info: () => Promise.resolve(aiProviderInfo()),
    ping: () => aiPing(),
    models: () => aiListModels(),
    summarizeLibrary: (question?: string) => summarizeLibrary(question),
    searchLibrary: (query: string) => searchLibrary(query),
  };
}
