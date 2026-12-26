import { describe, expect, it } from "vitest";
import { csvLine } from "../../src/domain/csv";
import { fileKind, opensAsNamed } from "../../src/domain/file-kind";
import { sizeInWords, storageCost } from "../../src/domain/storage-cost";

const text = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

describe("what a file is", () => {
  it.each([
    ["image/jpeg", "\xff\xd8\xff\xe0\0\x10JFIF"], ["image/png", "\x89PNG\r\n\x1a\n"], ["image/webp", "RIFF\0\0\0\0WEBPVP8 "], ["image/gif", "GIF89a"], ["image/heic", "\0\0\0\x18ftypheic"],
    ["application/pdf", "%PDF-1.7"], ["video/mp4", "\0\0\0\x18ftypisom"], ["video/mp4", "\0\0\0\x18ftypqt  "], ["application/zip", "PK\x03\x04"], ["application/x-ole-storage", "\xd0\xcf\x11\xe0\xa1\xb1"],
    [null, "<html><body>Sorry"], [null, ""],
  ])("is %s by its first bytes", (kind, bytes) => {
    expect(fileKind(text(bytes))).toBe(kind);
  });

  it.each<[string, Parameters<typeof opensAsNamed>[1], boolean]>([
    ["photo.JPG", "image/jpeg", true], ["photo.jpg", "image/png", true], ["photo.jpg", "image/heic", true], ["photo.jpg", null, false], ["photo.jpg", "application/pdf", false],
    ["invoice.pdf", "application/pdf", true], ["invoice.pdf", null, false], ["sheet.xlsx", "application/zip", true], ["notes.txt", null, true], ["no name", "image/jpeg", true],
  ])("%s that is %s opens as its name says: %s", (name, kind, opens) => {
    expect(opensAsNamed(name, kind)).toBe(opens);
  });
});

describe("what it costs to keep", () => {
  it.each([[0, 0], [10e9, 0], [10.1e9, 0.01], [30e9, 0.37], [110e9, 1.85]])("%d bytes cost $%d a month", (bytes, dollars) => {
    expect(storageCost(bytes)).toBe(dollars);
  });
  it("says a size in words", () => {
    expect([sizeInWords(900), sizeInWords(2_340_000), sizeInWords(30e9)]).toEqual(["1 kB", "2.3 MB", "30.0 GB"]);
  });
});

it("keeps commas, quotes and lines in a CSV file", () => {
  expect(csvLine(["a", 1, null, 'He said "no", and\nleft'])).toBe('a,1,,"He said ""no"", and\nleft"\r\n');
});
