import { describe, expect, it, vi, beforeEach } from "vitest";
import { readerPageSrc } from "./readerPage";

// downloadFileUrl touches the preload API; the reader only cares which urls it was handed.
vi.mock("@/lib/hibiki", () => ({
  hibiki: {},
  downloadFileUrl: (path: string) => `wrapped:${path}`,
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("readerPageSrc - every schemed url passes through untouched", () => {
  it("the apk image proxy's url is a url, not a file to rewrap (the pages-never-loaded bug)", () => {
    const proxied = "hibiki-apk-image://img?s=apkm%3A9124545289113350724&u=https%3A%2F%2Fcdn.example%2F001.webp";
    expect(readerPageSrc(proxied)).toBe(proxied);
  });

  it("plain http, https, data and blob urls load as themselves", () => {
    for (const url of ["https://cdn.example/1.webp", "http://cdn.example/1.jpg", "data:image/png;base64,AA", "blob:hibiki/chapter/3/1"]) {
      expect(readerPageSrc(url)).toBe(url);
    }
  });
});

describe("readerPageSrc - a downloaded chapter's pages are file paths", () => {
  it("an absolute path is handed to the download scheme untouched by the image proxy", () => {
    expect(readerPageSrc("/home/z/Downloads/Manga One/Chapter 3/0001.jpg")).toBe("wrapped:/home/z/Downloads/Manga One/Chapter 3/0001.jpg");
    expect(readerPageSrc("C:\\Users\\z\\Downloads\\Ch 3\\0001.jpg")).toBe("wrapped:C:\\Users\\z\\Downloads\\Ch 3\\0001.jpg");
  });

  it("a windows drive letter is a path, not a scheme", () => {
    // "C:" matches the scheme grammar's shape (letter + colon); a real reader never sees
    // single-letter schemes, and downloadFileUrl is where a Windows path belongs.
    expect(readerPageSrc("C:\\page.webp")).toBe("wrapped:C:\\page.webp");
  });
});
