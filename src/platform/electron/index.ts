import fs from "node:fs";
import path from "node:path";
import { app, shell, type BrowserWindow } from "electron";
import { ApkHostProcess, apkSourcesPort, locateApkHost, setApkHost, systemLocateOptions } from "./apkHost";
import { PageBridge } from "./apkPages";
import { createElectronPageDriver } from "./apkPageWindow";
import { desktopUpdateKey } from "@shared/appUpdateSelection";
import { electronSyncTransport } from "./syncTransport";
import type { Platform } from "../types";
import { electronAppInstaller } from "./appInstaller";
import { electronBrowser } from "./browser";
import { electronDb } from "./db";
import { electronDownloadTransfer } from "./downloadTransfer";
import { ElectronExtensionHost } from "./extensionHost";
import { electronFiles } from "./files";
import { electronHttp } from "./http";
import { electronPaths } from "./paths";
import { electronPlayer } from "./player";
import { electronSecureStore } from "./secureStore";

/** True when the APK host's data directory carries at least one installed APK source - the
 * cheap, JVM-free way to know the host is worth starting at boot (its installed extensions live
 * under <userData>/apk-host/exts, see apk-host's ExtensionStore). */
function hasInstalledApkSource(dataDir: string): boolean {
  try {
    return fs.readdirSync(path.join(dataDir, "exts")).some((name) => name.endsWith(".ext"));
  } catch {
    return false;
  }
}

/** `getWindow` is read at emit time: the window can be recreated (macOS `activate`) while the
 * backend keeps running. */
export function createElectronPlatform(getWindow: () => BrowserWindow | null): Platform {
  // APK sources run in a JVM process of their own (see apkHost.ts); an install without the jars or
  // a Java to run them simply has none, and the rest of the app does not know the difference.
  const apkLocation = locateApkHost(systemLocateOptions(app.getAppPath(), app.isPackaged ? process.resourcesPath : null));
  const apkHost = apkLocation ? new ApkHostProcess(apkLocation, path.join(app.getPath("userData"), "apk-host")) : null;
  setApkHost(apkHost);
  // Boot is when the JVM should come up, not the first install click: an antivirus's first-scan
  // delay of the runtime then happens while the user is still browsing (apkHost.warmUp). But the
  // JVM only ever serves APK (manga) sources - with none installed it would sit idle for the
  // whole session holding hundreds of megabytes, which is exactly the "500+ MB at idle" report.
  // So it warms at boot only for someone who actually has a manga source; anyone else gets it
  // on the first click that could ever need it (installing an APK source), paying the AV delay
  // they were warned about only in the one session it first appears in.
  if (hasInstalledApkSource(path.join(app.getPath("userData"), "apk-host"))) apkHost?.warmUp();
  // The pages APK sources load (a player embed whose requests give away the video) run as hidden windows here.
  if (apkHost) new PageBridge(apkHost, createElectronPageDriver);
  return {
    kind: "electron",
    capabilities: {
      windowControls: true,
      zoom: true,
      discordPresence: true,
      hardwareAccelerationToggle: true,
      revealLogFolder: true,
    },
    paths: electronPaths(),
    files: electronFiles,
    secureStore: electronSecureStore,
    http: electronHttp,
    downloads: electronDownloadTransfer,
    db: electronDb,
    browser: electronBrowser,
    player: electronPlayer,
    events: {
      emit(channel, payload) {
        const window = getWindow();
        if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
      },
    },
    app: {
      version: () => app.getVersion(),
      updateKey: () => desktopUpdateKey(process.platform, process.arch),
      openExternal: (url) => shell.openExternal(url),
      relaunch() {
        app.relaunch();
        app.exit();
      },
    },
    extensionHost: new ElectronExtensionHost(),
    appInstaller: electronAppInstaller,
    // Reaching another computer for device sync; this one also listens (main/sync.ts).
    syncTransport: electronSyncTransport,
    apkSources: apkHost ? apkSourcesPort(apkHost) : undefined,
  };
}
