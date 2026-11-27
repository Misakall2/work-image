import { describe, expect, it } from "vitest";
import { BEIJING_TIMEZONE, calculateBeijingDayAge, formatBeijingDate } from "./time.js";

describe("Beijing time helpers", () => {
  it("converts UTC instants across Beijing midnight accurately", () => {
    expect(BEIJING_TIMEZONE).toBe("Asia/Shanghai");

    // 2026-11-23 23:50:00+08:00 === 2026-11-23T15:50:00Z
    const beforeMidnightBj = new Date("2026-11-23T15:50:00.000Z");
    // 2026-11-24 00:05:00+08:00 === 2026-11-23T16:05:00Z
    const afterMidnightBj = new Date("2026-11-23T16:05:00.000Z");

    expect(formatBeijingDate(beforeMidnightBj)).toBe("2026-11-23");
    expect(formatBeijingDate(afterMidnightBj)).toBe("2026-11-24");
    expect(
      calculateBeijingDayAge(
        formatBeijingDate(beforeMidnightBj),
        formatBeijingDate(afterMidnightBj),
      ),
    ).toBe(2);
  });

  it("calculates 1-based day age on same day and rejects invalid dates", () => {
    expect(calculateBeijingDayAge("2026-11-23", "2026-11-23")).toBe(1);
    expect(calculateBeijingDayAge("2026-11-23", "2026-12-06")).toBe(14);
    expect(() => calculateBeijingDayAge("2026-02-30", "2026-03-01")).toThrow(RangeError);
    expect(() => formatBeijingDate(new Date("invalid"))).toThrow(RangeError);
  });
});
