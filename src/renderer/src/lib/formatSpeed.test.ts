// The speed readout's formatter: the two units a person reads, and the cutoff between them.
import { describe, expect, it } from "vitest";
import { formatSpeed } from "@/lib/formatSpeed";

describe("formatSpeed", () => {
  it("shows KB/s below 1 MB/s, never 0", () => {
    expect(formatSpeed(512 * 1024)).toBe("512 KB/s");
    expect(formatSpeed(300_000)).toBe("293 KB/s");
    expect(formatSpeed(50)).toBe("1 KB/s");
  });

  it("shows MB/s with one decimal from 1 MB/s up", () => {
    expect(formatSpeed(1024 * 1024)).toBe("1.0 MB/s");
    expect(formatSpeed(12.4 * 1024 * 1024)).toBe("12.4 MB/s");
    expect(formatSpeed(8 * 1024 * 1024 + 200 * 1024)).toBe("8.2 MB/s");
  });
});
