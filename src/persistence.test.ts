import { describe, expect, it, vi } from "vitest";
import { RecoveryWriter } from "./persistence";

describe("recovery writer", () => {
  it("serializes writes and saves the latest edit", async () => {
    let finish!: (revision: number) => void;
    const save = vi.fn()
      .mockImplementationOnce(() => new Promise<number>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(2);
    const writer = new RecoveryWriter("", 0, save, () => {});
    writer.update("first");
    const flushed = writer.flush();
    writer.update("latest");
    expect(save).toHaveBeenCalledTimes(1);
    finish(1);
    await flushed;
    expect(save.mock.calls).toEqual([["first", 0], ["latest", 1]]);
  });

  it("keeps failed edits for an explicit retry", async () => {
    const report = vi.fn();
    const save = vi.fn().mockRejectedValueOnce("disk full").mockResolvedValueOnce(1);
    const writer = new RecoveryWriter("", 0, save, report);
    writer.update("important");
    await expect(writer.flush()).rejects.toBe("disk full");
    writer.update("more important");
    await writer.retry();
    expect(save.mock.calls).toEqual([["important", 0], ["more important", 0]]);
    expect(report).toHaveBeenCalledWith("error", "disk full");
    expect(report).toHaveBeenLastCalledWith("saved");
  });

  it("does not lose an edit made immediately after a no-op flush", async () => {
    const save = vi.fn().mockResolvedValue(1);
    const writer = new RecoveryWriter("", 0, save, () => {});
    void writer.flush();
    writer.update("new");
    await writer.flush();
    expect(save).toHaveBeenCalledWith("new", 0);
  });

  it("debounces edits and flushes the latest content", async () => {
    vi.useFakeTimers();
    try {
      const save = vi.fn().mockResolvedValue(1);
      const writer = new RecoveryWriter("", 0, save, () => {});
      writer.update("a");
      await vi.advanceTimersByTimeAsync(200);
      writer.update("ab");
      await vi.advanceTimersByTimeAsync(349);
      expect(save).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(save).toHaveBeenCalledExactlyOnceWith("ab", 0);
    } finally {
      vi.useRealTimers();
    }
  });
});
