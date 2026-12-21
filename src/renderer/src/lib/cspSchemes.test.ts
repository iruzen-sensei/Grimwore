import { describe, expect, it } from "vitest";
// The index.html is loaded as a raw module (not via node:fs): the renderer suite runs through
// vite-electron-renderer, whose fs shim needs CommonJS `require` and dies on CI's Node - the
// same module-world workaround as locales.test.ts.
import html from "@/../index.html?raw";

/**
 * The CSP meta tag in index.html is the one place a custom scheme the app serves can be
 * forgotten. It happened once for real: `hibiki-download:` was in media-src (episode video)
 * and connect-src (fetch) but missing from img-src - downloaded manga chapters then rendered
 * as empty 24px rows, every page image silently blocked by the policy, `fetch()` of the same
 * URL still working, so nothing else looked wrong. This reads the real shipped tag and holds
 * every consumption route of every custom scheme against it.
 */
const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? "";

function directive(name: string): Set<string> {
  const part = policy.split(";").map((piece) => piece.trim()).find((piece) => piece.startsWith(`${name} `));
  return new Set(part ? part.slice(name.length + 1).split(/\s+/) : []);
}

describe("the CSP meta tag covers every custom scheme it serves", () => {
  it("is present and parseable", () => {
    expect(policy.length).toBeGreaterThan(0);
  });

  // hibiki-download: a downloaded episode's video (media-src, plus <video> needs Range requests),
  // its subtitles, and a downloaded manga chapter's pages (img-src); fetch() of it is connect-src.
  it("allows hibiki-download: for images, media and connect", () => {
    expect(directive("img-src")).toContain("hibiki-download:");
    expect(directive("media-src")).toContain("hibiki-download:");
    expect(directive("connect-src")).toContain("hibiki-download:");
  });

  // hibiki-profile: the profile banner - an <img> today.
  it("allows hibiki-profile: for images and connect", () => {
    expect(directive("img-src")).toContain("hibiki-profile:");
    expect(directive("connect-src")).toContain("hibiki-profile:");
  });

  // hibiki-apk-image: APK sources' posters and page images - <img> too.
  it("allows hibiki-apk-image: for images", () => {
    expect(directive("img-src")).toContain("hibiki-apk-image:");
  });
});
