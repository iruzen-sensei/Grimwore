// APK sources (Aniyomi extensions) on the desktop. Their code is Dalvik bytecode, so it runs in a
// JVM process of its own (apk-host/), started the first time something asks for it and spoken to
// over loopback HTTP with a token only this process knows. See apk-host/.../Server.kt for the
// routes; the port below turns them into what core/extensions expects (ApkSourcesPort).
import { spawn, type ChildProcess } from "node:child_process";
import { getNetworkConfig } from "../../core/networkConfig";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ApkSourcesPort } from "../types";
import type { SourceInfo } from "@shared/types";
import { logger } from "../../core/logger";

/** The scheme the page loads APK sources' pictures through (main/index.ts serves it from the host). */
export const APK_IMAGE_SCHEME = "hibiki-apk-image";
const IMAGE_BASE = `${APK_IMAGE_SCHEME}://img`;
const ICON_BASE = `${APK_IMAGE_SCHEME}://icon`;
const TOKEN_HEADER = "X-Hibiki-Token";
// Generous on purpose: on a real Windows machine an antivirus can hold an unsigned java.exe on
// its FIRST launch for well over a minute (a heuristic scan of the trimmed runtime), while every
// launch after that is near-instant (the verdict is cached). The host is also warmed up at boot
// (warmUp), so a slow first scan happens while nobody is waiting on a spinner.
const START_TIMEOUT_MS = 120_000;

export interface ApkHostLocation {
  /** The `java` executable. */
  java: string;
  /** The directory holding the host's jars. */
  libDir: string;
}

export interface LocateOptions {
  /** Where a packaged app keeps its resources, or null in development. */
  resourcesPath: string | null;
  /** The project folder in development. */
  appPath: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  exists: (path: string) => boolean;
}

/**
 * Finds the host's jars and a Java to run them with. A packaged app carries both (the jars and a
 * trimmed runtime under resources/apk-host); in development the jars come from the Gradle build
 * (`gradlew installDist` in apk-host/) and Java from HIBIKI_JAVA, JAVA_HOME or the PATH. Null when
 * either is missing, which leaves APK sources switched off rather than broken.
 */
export function locateApkHost(options: LocateOptions): ApkHostLocation | null {
  const { resourcesPath, appPath, platform, env, exists } = options;
  const exe = platform === "win32" ? "java.exe" : "java";
  const bundled = resourcesPath ? path.join(resourcesPath, "apk-host") : null;
  if (bundled && exists(path.join(bundled, "lib"))) {
    const java = path.join(bundled, "runtime", "bin", exe);
    return exists(java) ? { java, libDir: path.join(bundled, "lib") } : null;
  }
  const libDir = path.join(env.HIBIKI_APK_HOST_DIR ?? path.join(appPath, "apk-host", "build", "install", "apk-host"), "lib");
  if (!exists(libDir)) return null;
  const candidates = [env.HIBIKI_JAVA, env.JAVA_HOME ? path.join(env.JAVA_HOME, "bin", exe) : undefined];
  for (const candidate of candidates) if (candidate && exists(candidate)) return { java: candidate, libDir };
  // Left to the PATH; whether it exists is found out when it is started.
  return { java: exe, libDir };
}

export function systemLocateOptions(appPath: string, resourcesPath: string | null): LocateOptions {
  return { resourcesPath, appPath, platform: process.platform, env: process.env, exists: (p) => fs.existsSync(p) };
}

/** What the host answers a failed call with. */
export class ApkHostError extends Error {}

/** How long the JVM may sit with no call and no open connection before it is stopped. Picked so
 *  that a real read (a page every few seconds) or an install (minutes) never hits it, while the
 *  150-odd MB it holds stops weighing on a session that booted with a manga source installed but
 *  never opened one. The next call simply starts it again (~1s). */
export const APK_HOST_IDLE_MS = Number(process.env.HIBIKI_APK_IDLE_MS ?? 15 * 60_000);

/** The idle-stop decision, pure so it can be tested: idle means no open request and nothing
 *  since `lastUsedAt`. An in-flight call (a page window's long-poll, a download's fetch) is
 *  activity by itself - stopping under it would cut a stream the app is watching. */
export function shouldIdleStop(lastUsedAt: number, now: number, idleMs = APK_HOST_IDLE_MS, inFlight = 0): boolean {
  return inFlight === 0 && now - lastUsedAt >= idleMs;
}

/**
 * The host process: started on first use, restarted if it dies, stopped with the app. All calls
 * go through [request]; [fetchRaw] is for pictures, which are streamed on to the page.
 */
export class ApkHostProcess {
  private child: ChildProcess | null = null;
  private starting: Promise<{ port: number; token: string }> | null = null;
  private readonly startedListeners: Array<() => void> = [];
  private readonly stoppedListeners: Array<() => void> = [];

  /** The last moment any call reached the host (see fetchRaw, which funnels them all). */
  private lastUsedAt = 0;
  /** Calls in flight - including the page bridge's long-poll, which is "in flight" for the
   *  lifetime of its window. Idle means zero of these AND an old lastUsedAt. */
  private inFlight = 0;
  private idleTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly location: ApkHostLocation,
    private readonly dataDir: string,
  ) {}

  /** A named hold on the host, for callers whose stream outlives the call that opened it: the
   *  page bridge's long-poll resolves the moment headers arrive (so fetchRaw's own in-flight
   * count drops) but its body stays open for the window's lifetime. Hold the host and the idle
   * stop waits, because that stream IS activity. */
  retain(): void {
    this.inFlight++;
  }

  release(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  /** Stops the JVM after long idleness: nobody called, nothing is streaming, so the ~150 MB it
   *  holds is pure ballast. The next call starts it again (see request/fetchRaw -> start). */
  private watchIdle() {
    if (this.idleTimer) return;
    this.idleTimer = setInterval(() => {
      if (!this.child) return;
      if (shouldIdleStop(this.lastUsedAt, Date.now())) {
        logger.info("apk-host", "idle for " + Math.round(APK_HOST_IDLE_MS / 60_000) + " min - stopping the host (the next call restarts it)");
        void this.stop();
      }
    }, 30_000);
    this.idleTimer.unref?.();
  }

  /** True when at least one APK extension is installed on disk (<dataDir>/exts, the same place
   *  the host's ExtensionStore keeps them) - the one question about APK sources that can be
   *  answered without starting the JVM. */
  hasInstalledExtensions(): boolean {
    try {
      return fs.readdirSync(path.join(this.dataDir, "exts")).some((name) => name.endsWith(".ext"));
    } catch {
      return false;
    }
  }

  private start(): Promise<{ port: number; token: string }> {
    this.starting ??= new Promise((resolve, reject) => {
      const token = randomBytes(24).toString("hex");
      fs.mkdirSync(this.dataDir, { recursive: true });
      const child = spawn(
        this.location.java,
        [
          // A small, deliberately capped heap: the host streams images and answers source calls -
          // it never holds a chapter - and the JVM's own defaults (a 768m cap it happily grows
          // into) measured 552 MB PSS for the app at idle, the single biggest line of the
          // "500+ MB" report. SerialGC + tight metaspace/code-cache/stack caps fit the same work
          // in a fraction of that; an install's dex conversion is the one spike, and 192m covers
          // the largest fixture (MangaDex, 62 sources) with room to spare.
          "-Xms16m", "-Xmx192m", "-XX:+UseSerialGC",
          "-XX:MaxMetaspaceSize=96m", "-XX:ReservedCodeCacheSize=24m", "-Xss512k",
          "-Dfile.encoding=UTF-8", "-cp", path.join(this.location.libDir, "*"), "app.hibiki.apkhost.MainKt",
          "--data", this.dataDir, "--token", token, "--image-base", IMAGE_BASE,
          // Settings > Network's proxy: the extension sources' own requests ride it like
          // everything else (set at the spawn; a mid-session change reaches the next host).
          ...(getNetworkConfig().proxy ? ["--proxy", getNetworkConfig().proxy] : []),
        ],
        { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
      );
      this.child = child;
      this.watchIdle();
      let output = "";
      // The host's own words while failing to start, carried into the timeout/exit errors: a stack
      // trace from the trimmed runtime, a class it could not load - so one screenshot says why, not
      // only that it never came up. Capped, and flattened to one line for the dialog it ends up in.
      let stderrTail = "";
      let settled = false;
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.reset(child);
        child.kill();
        reject(new ApkHostError(message));
      };
      const failWithOutput = (message: string) => {
        const tail = `${stderrTail}\n${output}`.trim();
        fail(tail ? `${message}: ${tail.replace(/\s+/g, " ").slice(-360)}` : message);
      };
      const timer = setTimeout(() => failWithOutput("The APK source host did not start in time"), START_TIMEOUT_MS);
      child.stdout!.setEncoding("utf8");
      child.stdout!.on("data", (chunk: string) => {
        if (settled) return;
        output += chunk;
        const ready = /^READY (\d+)$/m.exec(output);
        if (ready) {
          settled = true;
          clearTimeout(timer);
          resolve({ port: Number(ready[1]), token });
          // After the promise settles, so a listener that calls the host finds it ready.
          queueMicrotask(() => this.startedListeners.forEach((listener) => listener()));
        }
      });
      child.stderr!.setEncoding("utf8");
      child.stderr!.on("data", (chunk: string) => {
        stderrTail = (stderrTail + chunk).slice(-1024);
        for (const line of chunk.split(/\r?\n/)) if (line.trim()) logger.debug("apk-host", line);
      });
      child.on("error", (error) => fail(`The APK source host could not be started: ${error.message}`));
      child.on("exit", (code) => {
        logger.info("apk-host", `exited with ${code}`);
        failWithOutput(`The APK source host exited (${code}) before it was ready`);
        this.reset(child);
      });
    });
    return this.starting;
  }

  /** Called each time the host process has started and is ready for requests. */
  onStarted(listener: () => void) {
    this.startedListeners.push(listener);
  }

  /** Called when the host process is gone: it exited, or was stopped. */
  onStopped(listener: () => void) {
    this.stoppedListeners.push(listener);
  }

  private reset(child: ChildProcess) {
    if (this.child === child) {
      this.child = null;
      this.starting = null;
      this.stoppedListeners.forEach((listener) => listener());
    }
  }

  /**
   * Closing its stdin is how the host knows to quit; the kill is for one that does not. Resolves once
   * the process is gone (its files are not held any longer).
   */
  stop(): Promise<void> {
    const child = this.child;
    if (!child) return Promise.resolve();
    this.child = null;
    this.starting = null;
    this.stoppedListeners.forEach((listener) => listener());
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    return new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      child.stdin?.end();
      setTimeout(() => child.kill(), 2_000).unref();
    });
  }

  /**
   * Starts the host without asking anything of it, at app boot. The JVM is then READY by the time
   * a first source install or extension listing needs it - without this, the app only spawns it
   * when a user is already staring at an install spinner, which is exactly when an antivirus's
   * first-scan delay of the runtime shows up as "the host did not start in time". A failure here
   * is only logged: the next real call retries the start and reports the error properly.
   */
  warmUp(): void {
    this.start().catch((error) => logger.warn("apk-host", `warm-up did not come up (the next call retries): ${error instanceof Error ? error.message : error}`));
  }

  async fetchRaw(pathAndQuery: string, init: RequestInit = {}): Promise<Response> {
    this.lastUsedAt = Date.now();
    this.inFlight++;
    try {
      const { port, token } = await this.start();
      const headers = new Headers(init.headers);
      headers.set(TOKEN_HEADER, token);
      return await fetch(`http://127.0.0.1:${port}${pathAndQuery}`, { ...init, headers });
    } finally {
      this.inFlight--;
    }
  }

  async request<T>(method: "GET" | "POST", route: string, body?: unknown): Promise<T> {
    const response = await this.fetchRaw(route, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      throw new ApkHostError(`The APK source host answered something unreadable (${response.status})`);
    }
    if (!response.ok) throw new ApkHostError((json as { error?: string }).error ?? `The APK source host answered ${response.status}`);
    return json as T;
  }
}

interface ExtensionsListing {
  sources: Array<SourceInfo & { packageName: string }>;
  extensions: Array<{ packageName: string; iconPath: string | null }>;
}

/** The address the page loads an extension's icon from (main/index.ts serves it from the host). */
export function apkIconUrl(packageName: string): string {
  return `${ICON_BASE}/${encodeURIComponent(packageName)}`;
}

/** The calls ExtensionRuntime makes of an APK source, each as the host's route for it. */
export function apkSourcesPort(host: ApkHostProcess): ApkSourcesPort {
  const call = <T>(sourceId: string, route: string, body: Record<string, unknown> = {}) =>
    host.request<T>("POST", `/source/${encodeURIComponent(sourceId)}/${route}`, body);
  const items = async <T>(sourceId: string, route: string, body: Record<string, unknown>) => (await call<{ items: T[] }>(sourceId, route, body)).items;
  return {
    list: async () => {
      // Nothing installed -> no JVM: answering "none" from a directory read (see
      // hasInstalledExtensions) keeps the host unstarted for the whole session, which is where
      // the idle-RAM report's single biggest line came from. The first install starts it.
      if (!host.hasInstalledExtensions()) return [];
      const { sources, extensions } = await host.request<ExtensionsListing>("GET", "/extensions");
      const hasIcon = new Set(extensions.filter((extension) => extension.iconPath).map((extension) => extension.packageName));
      return sources.map((source) => ({ ...source, iconUrl: hasIcon.has(source.packageName) ? apkIconUrl(source.packageName) : null }));
    },
    install: async (url, packageName) => {
      await host.request("POST", "/install", { url, packageName });
    },
    uninstall: async (packageName) => {
      await host.request("POST", "/uninstall", { packageName });
    },
    applyClearance: async (url, session) => {
      await host.request("POST", "/clearance", { url, userAgent: session.userAgent, cookies: session.cookies });
    },
    resetClearances: async () => {
      await host.request("POST", "/clearance/reset", {});
    },
    call: async (sourceId, method, args) => {
      // The desktop host routes by source-id prefix (see its Server.kt): a Mihon manga id
      // ("apkm:") gets the manga routes, an Aniyomi anime id the ones below.
      switch (method) {
        case "search": return items(sourceId, "search", { request: args[0] ?? {} });
        case "latest": return items(sourceId, "latest", { limit: Number(args[0] ?? 24) });
        case "getById": return call(sourceId, "getById", { id: String(args[0]) });
        case "getPlaybackGroups": return items(sourceId, "playbackGroups", { titleId: String(args[0]) });
        // (titleId, groupId, episodeId): an Aniyomi episode is found by its own id; the title is
        // for reading its number and name when the episode list hasn't been loaded this run.
        case "getPlayerLinks": return items(sourceId, "playerLinks", { titleId: String(args[0]), episodeId: String(args[2]) });
        case "getChapterList": return items(sourceId, "getChapterList", { titleId: String(args[0]) });
        case "getPageList": return items(sourceId, "getPageList", { titleId: String(args[0]), chapterId: String(args[1]) });
        case "getSettings": return call(sourceId, "filterCatalog");
        case "readSettings": return call(sourceId, "readSettings");
        case "writeSetting": return call(sourceId, "writeSetting", { key: String(args[0]), value: args[1] == null ? null : String(args[1]) });
        default: throw new Error(`APK sources do not support ${method}()`);
      }
    },
  };
}

let instance: ApkHostProcess | null = null;

/** The running application's host, or null when this install cannot run APK sources. */
export function getApkHost(): ApkHostProcess | null {
  return instance;
}

export function setApkHost(host: ApkHostProcess | null) {
  instance = host;
}
