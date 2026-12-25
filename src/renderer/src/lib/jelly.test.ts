// The Jelly Slider's physics, tested without a DOM (the component itself is verified live):
// the springs from the study it comes from, and the value geometry both sides must agree on.
import { describe, expect, it } from "vitest";
import { clamp, keyboardValue, spring, stepSpring } from "./jelly";

describe("stepSpring", () => {
  it("pulls a spring to its target and settles", () => {
    const s = spring(0, 900, 50);
    s.t = 100;
    for (let i = 0; i < 300; i++) stepSpring(s, 1 / 60);
    expect(s.x).toBeCloseTo(100, 5);
    expect(s.v).toBeCloseTo(0, 5);
  });

  it("the follow spring does not overshoot; the bubble spring does", () => {
    // The study's tokens: follow (900 50) has no overshoot, bubble (420 22) has one.
    const follow = spring(0, 900, 50);
    const bubble = spring(0, 420, 22);
    follow.t = 100;
    bubble.t = 100;
    let followPeak = 0;
    let bubblePeak = 0;
    for (let i = 0; i < 600; i++) {
      stepSpring(follow, 1 / 60);
      stepSpring(bubble, 1 / 60);
      followPeak = Math.max(followPeak, follow.x);
      bubblePeak = Math.max(bubblePeak, bubble.x);
    }
    expect(followPeak).toBeLessThanOrEqual(100 + 1e-6);
    expect(bubblePeak).toBeGreaterThan(100);
  });

  it("clamps dt, so a dropped frame cannot explode it", () => {
    const s = spring(0, 900, 50);
    s.t = 100;
    for (let i = 0; i < 10; i++) stepSpring(s, 5);
    expect(Number.isFinite(s.x)).toBe(true);
  });
});

describe("clamp", () => {
  it("holds the range and quantizes to the step", () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
    expect(clamp(0.37, 0, 1, 0.25)).toBe(0.25);
    expect(clamp(0.13, 0, 1, 0.25)).toBe(0.25);
  });
});

describe("keyboardValue", () => {
  it("steps with the arrows and jumps with Home/End", () => {
    expect(keyboardValue(5, "ArrowRight", 0, 10, 1, "ltr")).toBe(6);
    expect(keyboardValue(5, "ArrowLeft", 0, 10, 1, "ltr")).toBe(4);
    expect(keyboardValue(5, "Home", 0, 10, 1, "ltr")).toBe(0);
    expect(keyboardValue(5, "End", 0, 10, 1, "ltr")).toBe(10);
    expect(keyboardValue(5, "PageUp", 0, 10, 1, "ltr")).toBeCloseTo(6, 6);
  });

  it("flips its steps in RTL, like the reader's direction setting", () => {
    expect(keyboardValue(5, "ArrowRight", 0, 10, 1, "rtl")).toBe(4);
    expect(keyboardValue(5, "Home", 0, 10, 1, "rtl")).toBe(10);
  });

  it("never leaves the range", () => {
    expect(keyboardValue(10, "ArrowRight", 0, 10, 1, "ltr")).toBe(10);
    expect(keyboardValue(0, "ArrowLeft", 0, 10, 1, "ltr")).toBe(0);
  });

  it("leaves unknown keys alone", () => {
    expect(keyboardValue(5, "q", 0, 10, 1, "ltr")).toBe(5);
  });
});
