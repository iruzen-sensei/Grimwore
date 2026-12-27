import { describe, expect, it } from "vitest";
import { edgeFadeStyle } from "@/lib/scrollEdges";

describe("edgeFadeStyle", () => {
  it("adds no mask when nothing is clipped", () => {
    expect(edgeFadeStyle({ start: false, end: false })).toBeUndefined();
  });

  it("fades only the end that still has content", () => {
    const style = edgeFadeStyle({ start: false, end: true });
    expect(style?.maskImage).toBe("linear-gradient(to right, #000 0, #000 calc(100% - 24px), transparent 100%)");
  });

  it("fades only the start when the row is scrolled to its end", () => {
    const style = edgeFadeStyle({ start: true, end: false });
    expect(style?.maskImage).toBe("linear-gradient(to right, transparent 0, #000 20px, #000 100%)");
  });

  it("fades both ends in the middle of a long row, in both prefixed and standard form", () => {
    const style = edgeFadeStyle({ start: true, end: true });
    expect(style?.maskImage).toBe("linear-gradient(to right, transparent 0, #000 20px, #000 calc(100% - 24px), transparent 100%)");
    expect(style?.WebkitMaskImage).toBe(style?.maskImage);
  });
});
