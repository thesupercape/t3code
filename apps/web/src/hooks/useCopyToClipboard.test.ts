import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { COMPOSER_CONTEXT_CLIPBOARD_MIME } from "@t3tools/shared/composerContextClipboard";

import {
  writeImageToClipboard,
  writeResolvedTextToClipboard,
  writePngToClipboard,
  writeTextToClipboard,
} from "./useCopyToClipboard";

describe("writeTextToClipboard", () => {
  it("recovers an asynchronously resolved path after the gesture clipboard write fails", async () => {
    const writeClipboard = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("window", { desktopBridge: { writeClipboard } });
    vi.stubGlobal("navigator", {
      clipboard: {
        write: vi.fn().mockRejectedValue(new Error("focus")),
        writeText: vi.fn().mockRejectedValue(new Error("focus")),
      },
    });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        readonly data: unknown;
        constructor(data: unknown) {
          this.data = data;
        }
      },
    );
    await expect(
      writeResolvedTextToClipboard(Promise.resolve("/fixture/path"), "path"),
    ).resolves.toBe(true);
    expect(writeClipboard).toHaveBeenCalledExactlyOnceWith({ text: "/fixture/path" });
  });

  it("recovers an image write with fake native clipboard bytes only", async () => {
    const writeClipboard = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("window", { desktopBridge: { writeClipboard } });
    vi.stubGlobal("navigator", {
      clipboard: { write: vi.fn().mockRejectedValue(new Error("permission")) },
    });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        readonly data: unknown;
        constructor(data: unknown) {
          this.data = data;
        }
      },
    );
    const bytes = new Uint8Array([137, 80, 78, 71]);
    await expect(
      writeImageToClipboard(Promise.resolve(new Blob([bytes], { type: "image/png" }))),
    ).resolves.toBeUndefined();
    expect(writeClipboard).toHaveBeenCalledExactlyOnceWith({ png: bytes });
  });
  it.each(["workspace path", "file path", "message", "branch", "URL"])(
    "uses the main-process clipboard when the renderer rejects copying %s",
    async (target) => {
      const writeClipboard = vi.fn().mockResolvedValue(true);
      const writeText = vi
        .fn()
        .mockRejectedValue(new DOMException("Document is not focused.", "NotAllowedError"));
      vi.stubGlobal("window", { desktopBridge: { writeClipboard } });
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      await expect(writeTextToClipboard("fixture only", target)).resolves.toBe(true);
      expect(writeClipboard).toHaveBeenCalledWith({ text: "fixture only" });
    },
  );

  it("copies through the native bridge without a browser clipboard and reports native failure", async () => {
    const writeClipboard = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    vi.stubGlobal("window", { desktopBridge: { writeClipboard } });
    vi.stubGlobal("navigator", {});
    await expect(writeTextToClipboard("fixture path")).resolves.toBe(true);
    await expect(writeTextToClipboard("fixture message")).rejects.toThrow(/clipboard/i);
  });

  it("preserves rich message and context HTML through the main-process fallback", async () => {
    const writeClipboard = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("window", { desktopBridge: { writeClipboard } });
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("permission denied")) },
    });
    const fragment = JSON.stringify({ version: 1, source: {}, records: [] });
    await expect(
      writeTextToClipboard("Message", "message", {
        [COMPOSER_CONTEXT_CLIPBOARD_MIME]: fragment,
        "text/html": "<b>Message</b>",
      }),
    ).resolves.toBe(true);
    expect(writeClipboard).toHaveBeenCalledWith({
      text: "Message",
      html: expect.stringContaining("data-t3-context-fragment="),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps caller-built rich HTML when attaching a context fragment", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", { clipboard: { write, writeText: vi.fn() } });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly data: Record<string, Blob>) {}
      },
    );
    const fragment = JSON.stringify({ version: 1, source: {}, records: [] });
    const rich = "<p><strong>Message</strong></p>";

    await expect(
      writeTextToClipboard("Message", undefined, {
        [COMPOSER_CONTEXT_CLIPBOARD_MIME]: fragment,
        "text/html": rich,
      }),
    ).resolves.toBe(true);

    const items = write.mock.calls[0]![0] as Array<{ data: Record<string, Blob> }>;
    const html = await items[0]!.data["text/html"]!.text();
    expect(html).toContain(rich);
    expect(html).toContain("data-t3-context-fragment=");
  });
});

describe("writePngToClipboard", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts the write before the image is ready, so the click still counts", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { write } });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly data: Record<string, Promise<Blob>>) {}
      },
    );
    let finish: (png: Blob) => void = () => {};
    const png = new Promise<Blob>((resolve) => {
      finish = resolve;
    });

    const copied = writePngToClipboard(() => png);
    expect(write).toHaveBeenCalledTimes(1);
    const items = write.mock.calls[0]![0] as Array<{ data: Record<string, Promise<Blob>> }>;
    expect(items[0]!.data["image/png"]).toBe(png);
    finish(new Blob([], { type: "image/png" }));
    await expect(copied).resolves.toBe(true);
  });
});
