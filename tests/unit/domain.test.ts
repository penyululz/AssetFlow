import { describe, expect, test } from "vitest";
import { fingerprint } from "@/lib/domain/fingerprint";
import { isIpAddress } from "@/lib/domain/ip";
import { normalizeName, tidyName } from "@/lib/domain/names";
import { formatTag, kindLetter } from "@/lib/domain/tags";

describe("names", () => {
  test("tidyName trims and collapses inner whitespace but keeps the typed case", () => {
    expect(tidyName("  Document \t  Camera ")).toBe("Document Camera");
  });
  test("normalizeName ignores case and spacing", () => {
    expect(normalizeName(" document   CAMERA")).toBe(normalizeName("Document Camera"));
  });
});

describe("tags", () => {
  test("formats lab code, kind letter and a three-digit number", () => {
    expect(formatTag("L2", "equipment", 3)).toBe("L2-E-003");
    expect(formatTag("L2", "tool", 12)).toBe("L2-T-012");
    expect(formatTag("L2", "supply", 1)).toBe("L2-S-001");
  });
  test("keeps counting past 999 without truncating", () => {
    expect(formatTag("L2", "equipment", 1000)).toBe("L2-E-1000");
  });
  test("kind letters", () => {
    expect([kindLetter("equipment"), kindLetter("tool"), kindLetter("supply")]).toEqual(["E", "T", "S"]);
  });
});

describe("ip addresses", () => {
  test.each(["10.0.0.1", "192.168.1.254", "::1", "fe80::1", "2001:db8::8a2e:370:7334"])("accepts %s", (value) => {
    expect(isIpAddress(value)).toBe(true);
  });
  test.each(["10.0.0.999", "10.0.0", "hello", "1.2.3.4.5", "12345::", ""])("rejects %s", (value) => {
    expect(isIpAddress(value)).toBe(false);
  });
});

describe("fingerprint", () => {
  test("is the same whatever the key order", () => {
    expect(fingerprint("item.create", { a: 1, b: { c: 2, d: [1, 2] } })).toBe(fingerprint("item.create", { b: { d: [1, 2], c: 2 }, a: 1 }));
  });
  test("changes when a value or the action changes", () => {
    expect(fingerprint("item.create", { a: 1 })).not.toBe(fingerprint("item.create", { a: 2 }));
    expect(fingerprint("item.create", { a: 1 })).not.toBe(fingerprint("lab.create", { a: 1 }));
  });
});
