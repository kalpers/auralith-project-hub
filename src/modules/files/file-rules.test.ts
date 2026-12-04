import { createServer, type AddressInfo } from "node:net";

import { describe, expect, it } from "vitest";

import { checkKey } from "@/infrastructure/files/file-storage";
import { createClamavScanner, readClamavReply } from "@/infrastructure/scanning/clamav";

import { GIF, HTML, makePdf, MP4, PNG, SVG, WAV } from "../../../tests/helpers/sample-files";
import { detectKind, detectSize } from "./detect-kind";
import { imageIdsIn, mayRemoveAttachment } from "./attachments";
import {
  attachmentIdFromUrl,
  attachmentUrl,
  fileHeaders,
  fileNameInput,
  generatedName,
  isUnnamed,
  previewOf,
  readRange,
  sizeText,
} from "./file-rules";

// Ported from the Knowledge Hub's file rule tests (Phase 11), without file versions and names
// unique per page, with this product's pasted-image names, addresses and removal rule.

describe("names", () => {
  it.each([
    ["report.pdf", "report.pdf"],
    ["  spaced.txt ", "spaced.txt"],
    ["Ünïcode 日本.png", "Ünïcode 日本.png"],
    [".hidden", ".hidden"],
    ["e\u0301.txt", "é.txt"],
    // Turns text around, so gpj.exe would look like exe.jpg.
    ["photo\u202egpj.exe", "photogpj.exe"],
    ["zero\u200bwidth", "zerowidth"],
    ["x".repeat(200), "x".repeat(200)],
  ])("accepts %j", (value, name) => {
    expect(fileNameInput.parse(value)).toBe(name);
  });

  it.each(["", "  ", ".", "..", "a/b", "a\\b", "../x", "C:\\x", "a\u0000b", "a\nb", "a\tb", "\u2028", "\u200b", "\ud800", "x".repeat(201)])(
    "refuses %j",
    (value) => {
      expect(fileNameInput.safeParse(value).success).toBe(false);
    },
  );

  it("names pasted images by when they arrived (D13)", () => {
    const at = new Date("2026-12-03T14:15:02.123Z");
    expect(generatedName("image/jpeg", at)).toBe("pasted-image-20261203-141502.jpg");
    expect(generatedName("image/png", at)).toBe("pasted-image-20261203-141502.png");
    expect(generatedName("text/plain", at)).toBe("pasted-image-20261203-141502");
    expect(fileNameInput.parse(generatedName("image/webp", at))).toBe("pasted-image-20261203-141502.webp");
    expect(["image.png", "IMAGE.JPG", "image.jpeg", "image.webp"].every(isUnnamed)).toBe(true);
    expect(["photo.png", "image.png.exe", "my image.png", "image.svg"].some(isUnnamed)).toBe(false);
  });

  it("says sizes", () => {
    expect([0, 1023, 1024, 1536, 1024 * 1024 * 100].map(sizeText)).toEqual(["0 B", "1023 B", "1 KB", "1.5 KB", "100 MB"]);
  });
});

describe("kinds, from the first bytes", () => {
  it.each<[string, Buffer, string]>([
    ["PNG", PNG, "image/png"],
    ["GIF", GIF, "image/gif"],
    ["JPEG", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]), "image/jpeg"],
    ["MP4", MP4, "video/mp4"],
    ["WAV", WAV, "audio/wav"],
    ["PDF", makePdf("a"), "application/pdf"],
    ["text", Buffer.from("plain words"), "text/plain"],
    ["HTML", HTML, "text/plain"],
    ["SVG", SVG, "text/plain"],
    ["XML with SVG", Buffer.concat([Buffer.from('<?xml version="1.0"?>'), SVG]), "text/plain"],
    ["HTML after a byte order mark", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), HTML]), "text/plain"],
    ["a program", Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]), "application/octet-stream"],
    ["a ZIP", Buffer.from([0x50, 0x4b, 3, 4, 20, 0, 0, 0, 0, 0]), "application/octet-stream"],
    ["UTF-16 HTML", Buffer.from("\ufeff<script>", "utf16le"), "application/octet-stream"],
    ["nothing", Buffer.alloc(0), "application/octet-stream"],
    ["noise", Buffer.from([0xff, 0xfe, 0xfd, 1, 2, 3, 0, 9]), "application/octet-stream"],
    // Two kinds at once are only the one they begin as, and are never sent as the other.
    ["a GIF that is also a script", Buffer.concat([GIF, Buffer.from("/*"), HTML]), "image/gif"],
    ["HTML hiding a PNG", Buffer.concat([HTML, PNG]), "application/octet-stream"],
    ["a PNG signature cut short", PNG.subarray(0, 6), "application/octet-stream"],
  ])("%s", async (_name, bytes, kind) => {
    expect(await detectKind(bytes, true)).toBe(kind);
  });

  it("reads text whose last character was cut", async () => {
    const text = Buffer.from("日本");
    expect(await detectKind(text.subarray(0, 5), false)).toBe("text/plain");
    expect(await detectKind(text.subarray(0, 5), true)).toBe("application/octet-stream");
  });

  it("measures images, and nothing it can't", () => {
    expect(detectSize(PNG, "image/png")).toEqual({ width: 1, height: 1 });
    expect(detectSize(PNG.subarray(0, 10), "image/png")).toBeUndefined();
    expect(detectSize(PNG, "text/plain")).toBeUndefined();
  });

  it("previews only known kinds", () => {
    expect(["image/png", "video/webm", "audio/ogg", "application/pdf", "text/plain"].map(previewOf)).toEqual(["image", "video", "audio", "pdf", "text"]);
    for (const kind of ["text/html", "image/svg+xml", "application/xhtml+xml", "text/javascript", "application/octet-stream", "toString"]) {
      expect(previewOf(kind)).toBe("none");
    }
  });
});

describe("headers", () => {
  const headers = (kind: string, name = "a.bin", download = false) => fileHeaders({ kind, name, objectId: "id" }, download);

  it("name only kinds that are safe to open", () => {
    expect(headers("image/png")).toMatchObject({ "Content-Type": "image/png" });
    expect(headers("image/png")["Content-Disposition"]).toMatch(/^inline;/);
    expect(headers("image/png", "a", true)["Content-Disposition"]).toMatch(/^attachment;/);
    for (const kind of ["text/plain", "text/html", "image/svg+xml", "application/pdf", "text/xml", "application/octet-stream"]) {
      expect(headers(kind)["Content-Type"]).toBe("application/octet-stream");
      expect(headers(kind)["Content-Disposition"]).toMatch(/^attachment;/);
    }
  });

  it("always forbid guessing, running, framing, sharing and keeping", () => {
    for (const kind of ["image/png", "text/html"]) {
      expect(headers(kind)).toMatchObject({
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Cache-Control": "private, no-cache",
      });
    }
  });

  it("keep any name inside its quotes", () => {
    for (const name of ['a"; evil="x.html', "a\\b%0d%0aX: y", "日本's (1)*.txt", "a;b,c"]) {
      const value = headers("image/png", name)["Content-Disposition"];
      expect(value).toMatch(/^inline; filename="[^"\\%]*"; filename\*=UTF-8''[A-Za-z0-9%!~._-]*$/);
      expect(() => new Headers({ "Content-Disposition": value })).not.toThrow();
      expect(decodeURIComponent(value.split("UTF-8''")[1])).toBe(name);
    }
  });
});

it.each<[string | null, ReturnType<typeof readRange>]>([
  [null, undefined],
  ["bytes=0-9", { start: 0, end: 9 }],
  ["bytes=90-", { start: 90, end: 99 }],
  ["bytes=90-500", { start: 90, end: 99 }],
  ["bytes=-10", { start: 90, end: 99 }],
  ["bytes=-500", { start: 0, end: 99 }],
  ["bytes=100-", "unsatisfiable"],
  ["bytes=-0", "unsatisfiable"],
  ["bytes=9-1", undefined],
  ["bytes=-", undefined],
  ["bytes=0-1,5-6", undefined],
  ["bytes=a-b", undefined],
  ["items=0-1", undefined],
  ["bytes=99999999999999999999-", undefined],
])("range %j", (header, range) => {
  expect(readRange(header, 100)).toEqual(range);
});

it("a range of an empty file can't be met", () => {
  expect(readRange("bytes=0-", 0)).toBe("unsatisfiable");
  expect(readRange("bytes=-5", 0)).toBe("unsatisfiable");
});

describe("attachments", () => {
  const id = "7d0f6f0e-6f0c-4a53-9d8d-0a4f3cf7f1c1";

  it("are opened only at this site's authorized address (D21)", () => {
    expect(attachmentUrl(id)).toBe(`/api/attachments/${id}`);
    expect(attachmentUrl(id, true)).toBe(`/api/attachments/${id}?download`);
    expect(attachmentIdFromUrl(`/api/attachments/${id}`)).toBe(id);
    expect(attachmentIdFromUrl(`http://127.0.0.1:3200/api/attachments/${id.toUpperCase()}?download`)).toBe(id);
    for (const other of [
      `/api/attachments/${id}/x`,
      `/api/files/${id}`,
      "https://example.com/x.png",
      "data:image/png;base64,AAAA",
      `/api/attachments/${id.slice(1)}`,
      "javascript:alert(1)",
    ]) {
      expect(attachmentIdFromUrl(other)).toBeUndefined();
    }
  });

  it("can be removed by their uploader with attach, or by anyone with delete (D12)", () => {
    const me = "a";
    expect(mayRemoveAttachment(new Set(["items.attach"]), me, me)).toBe(true);
    expect(mayRemoveAttachment(new Set(["items.attach"]), me, "b")).toBe(false);
    expect(mayRemoveAttachment(new Set(["items.delete"]), me, "b")).toBe(true);
    expect(mayRemoveAttachment(new Set(["items.edit", "project.browse"]), me, me)).toBe(false);
  });

  it("are found wherever a document shows them", () => {
    const image = (attachmentId: string) => ({ type: "image", attrs: { attachmentId, alt: null, width: null } });
    const doc = {
      type: "doc",
      content: [
        image("a"),
        { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph" }, image("b")] }] },
        { type: "paragraph", content: [{ type: "text", text: "image" }] },
      ],
    };
    expect(imageIdsIn(doc)).toEqual(["a", "b"]);
    expect(imageIdsIn(null)).toEqual([]);
  });
});

it("storage keys never lead anywhere else", () => {
  expect(() => checkKey("7d0f6f0e-6f0c-4a53-9d8d-0a4f3cf7f1c1")).not.toThrow();
  for (const key of ["", "..", "../x", "a/b", "7d0f6f0e-6f0c-4a53-9d8d-0a4f3cf7f1c1/..", "7D0F6F0E-6F0C-4A53-9D8D-0A4F3CF7F1C1", "7d0f6f0e-6f0c-4a53-9d8d-0a4f3cf7f1c1\n"]) {
    expect(() => checkKey(key)).toThrow();
  }
});

describe("ClamAV", () => {
  it.each([
    ["stream: OK\0", true],
    ["stream: Eicar-Test-Signature FOUND\0", false],
  ])("reads %j", (reply, clean) => {
    expect(readClamavReply(reply)).toBe(clean);
  });

  it.each(["", "stream: OK FOUND OK", "INSTREAM size limit exceeded. ERROR\0", "stream: x ERROR", "OK", "stream: OK\0stream: OK\0"])(
    "takes %j as no verdict",
    (reply) => {
      expect(() => readClamavReply(reply)).toThrow();
    },
  );

  async function withServer(answer: (received: Buffer) => string | undefined, work: (port: number) => Promise<void>) {
    const server = createServer((socket) => {
      let received = Buffer.alloc(0);
      socket.on("error", () => {});
      socket.on("data", (data: Buffer) => {
        received = Buffer.concat([received, data]);
        const reply = answer(received);
        if (reply !== undefined) socket.end(reply);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await work((server.address() as AddressInfo).port);
    } finally {
      server.close();
    }
  }
  async function* chunks(...parts: string[]) {
    for (const part of parts) yield Buffer.from(part);
  }
  const ended = (received: Buffer) => received.subarray(-4).equals(Buffer.alloc(4));

  it("sends each part after its length, and ends with none", async () => {
    let seen: Buffer = Buffer.alloc(0);
    await withServer(
      (received) => {
        seen = received;
        return ended(received) ? "stream: OK\0" : undefined;
      },
      async (port) => {
        expect(await createClamavScanner({ host: "127.0.0.1", port })(chunks("ab", "", "cde"))).toBe(true);
      },
    );
    expect(seen.toString("latin1")).toBe("zINSTREAM\0\0\0\0\x02ab\0\0\0\x03cde\0\0\0\0");
  });

  it("fails when it hangs up, refuses part way, or isn't there", async () => {
    await withServer(() => "", async (port) => {
      await expect(createClamavScanner({ host: "127.0.0.1", port })(chunks("a"))).rejects.toThrow();
    });
    async function* endless() {
      for (let count = 0; count < 2000; count += 1) yield Buffer.alloc(64 * 1024);
    }
    await withServer(
      (received) => (received.length > 1000 ? "INSTREAM size limit exceeded. ERROR\0" : undefined),
      async (port) => {
        await expect(createClamavScanner({ host: "127.0.0.1", port })(endless())).rejects.toThrow();
      },
    );
    await expect(createClamavScanner({ host: "127.0.0.1", port: 1 })(chunks("a"))).rejects.toThrow();
  });
});
