import { execSync } from "node:child_process";

/**
 * The build id that makes two builds of the same package.json version tellable apart:
 * "<short commit>-<day it was built>", e.g. "8cd2070-2026-12-22". Vite bakes it into the
 * renderer (`__HIBIKI_BUILD_ID__`, shown in Settings → Data), and CI stamps the same value
 * into the installer's file name (electron-builder's `${env.HIBIKI_BUILD_ID}`) - so the app
 * on screen and the file it came from always name the same build.
 *
 * The HIBIKI_BUILD_ID env var wins, so CI can pass its own SHA; then git; then a bare "dev"
 * (a checkout without git still builds, just unidentifiable).
 */
export function buildId(root: string): string {
  const fromEnv = process.env.HIBIKI_BUILD_ID;
  if (fromEnv) return fromEnv;
  try {
    const sha = execSync("git rev-parse --short=7 HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return `${sha}-${new Date().toISOString().slice(0, 10)}`;
  } catch {
    return "dev";
  }
}
