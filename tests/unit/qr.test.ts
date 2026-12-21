import { describe, expect, test } from "vitest";
import { formatBits, qrLink, qrMatrix, qrMatrixWithMask, qrPenalty, QR_QUIET_ZONE, rsEncode } from "@/lib/domain/qr";

const TOO_LONG = "Text is too long for a QR label (62 bytes at most).";

/**
 * Test-only reader. It re-derives the function-pattern map, the zig-zag order and the mask formulas on its own
 * and shares nothing with the encoder except rsEncode, which has its own published test above.
 */
function readQr(m: boolean[][]): string {
  const size = m.length;
  const version = (size - 17) / 4;
  const dark = (r: number, c: number) => m[r]![c]!;

  // Format information, first copy, as [row, col] pairs from bit 14 (first) down to bit 0.
  const copy1: [number, number][] = [];
  for (let c = 0; c <= 5; c++) copy1.push([8, c]);
  copy1.push([8, 7], [8, 8], [7, 8]);
  for (let r = 5; r >= 0; r--) copy1.push([r, 8]);
  const raw = copy1.reduce((acc, [r, c]) => (acc << 1) | (dark(r, c) ? 1 : 0), 0);
  const fmt = raw ^ 0x5412;
  expect(fmt >> 13).toBe(0); // level M
  const mask = (fmt >> 10) & 7;

  // Function modules.
  const fn = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const box = (r0: number, c0: number, r1: number, c1: number) => {
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (r >= 0 && c >= 0 && r < size && c < size) fn[r]![c] = true;
  };
  box(0, 0, 8, 8);
  box(0, size - 8, 8, size - 1);
  box(size - 8, 0, size - 1, 8);
  for (let i = 0; i < size; i++) fn[6]![i] = fn[i]![6] = true;
  if (version >= 2) box(size - 9, size - 9, size - 5, size - 5);
  if (version >= 7) {
    const middle = { 7: 22, 8: 24, 9: 26 }[version]!;
    for (const [r, c] of [[6, middle], [middle, 6], [middle, middle], [middle, size - 7], [size - 7, middle]] as const) box(r - 2, c - 2, r + 2, c + 2);
    box(0, size - 11, 5, size - 9);
    box(size - 11, 0, size - 9, 5);
  }

  const maskHit = (i: number, j: number) => {
    switch (mask) {
      case 0: return (i + j) % 2 === 0;
      case 1: return i % 2 === 0;
      case 2: return j % 3 === 0;
      case 3: return (i + j) % 3 === 0;
      case 4: return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0;
      case 5: return ((i * j) % 2) + ((i * j) % 3) === 0;
      case 6: return (((i * j) % 2) + ((i * j) % 3)) % 2 === 0;
      default: return (((i + j) % 2) + ((i * j) % 3)) % 2 === 0;
    }
  };

  // Zig-zag read: two-column strips from the right, upward then downward, skipping column 6.
  const bits: number[] = [];
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    for (let k = 0; k < size; k++) {
      const row = upward ? size - 1 - k : k;
      for (const c of [col, col - 1]) {
        if (fn[row]![c]) continue;
        bits.push((dark(row, c) !== maskHit(row, c) ? 1 : 0));
      }
    }
    upward = !upward;
  }
  const total = [26, 44, 70, 100, 134, 172, 196, 242, 292][version - 1]!;
  const remainder = [0, 7, 7, 7, 7, 7, 0, 0, 0][version - 1]!;
  expect(bits.length).toBe(total * 8 + remainder);
  const words: number[] = [];
  for (let i = 0; i < total; i++) words.push(parseInt(bits.slice(i * 8, i * 8 + 8).join(""), 2));

  const dataCount = [16, 28, 44, 64, 86, 108, 124, 154, 182][version - 1]!;
  const ecPer = [10, 16, 26, 18, 24, 16, 18, 22, 22][version - 1]!;
  const lengths = [[16], [28], [44], [32, 32], [43, 43], [27, 27, 27, 27], [31, 31, 31, 31], [38, 38, 39, 39], [36, 36, 36, 37, 37]][version - 1]!;
  const blocks = lengths.length;
  const data: number[] = [];
  const blockData: number[][] = Array.from({ length: blocks }, () => []);
  const blockEc: number[][] = Array.from({ length: blocks }, () => []);
  for (let i = 0, at = 0; at < dataCount; i++) lengths.forEach((length, b) => i < length && blockData[b]!.push(words[at++]!));
  for (let i = 0; i < ecPer * blocks; i++) blockEc[i % blocks]!.push(words[dataCount + i]!);
  for (let b = 0; b < blocks; b++) {
    expect(blockData[b]!.length).toBe(lengths[b]);
    expect(blockEc[b]).toEqual(rsEncode(blockData[b]!, ecPer));
    data.push(...blockData[b]!);
  }

  const stream = data.map((w) => w.toString(2).padStart(8, "0")).join("");
  expect(stream.slice(0, 4)).toBe("0100");
  const count = parseInt(stream.slice(4, 12), 2);
  const bytes = new Uint8Array(count);
  for (let i = 0; i < count; i++) bytes[i] = parseInt(stream.slice(12 + i * 8, 20 + i * 8), 2);
  return new TextDecoder().decode(bytes);
}

function versionOf(m: boolean[][]) {
  return (m.length - 17) / 4;
}

describe("Reed-Solomon", () => {
  test("matches the published 1-M HELLO WORLD example", () => {
    expect(rsEncode([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17], 10)).toEqual([
      196, 35, 39, 119, 235, 215, 231, 226, 93, 23,
    ]);
  });
});

describe("format information", () => {
  test("matches the standard's table for level M", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((m) => formatBits("M", m))).toEqual([
      "101010000010010", "101000100100101", "101111001111100", "101101101001011",
      "100010111111001", "100000011001110", "100111110010111", "100101010100000",
    ]);
  });
});

describe("version choice", () => {
  test("uses the smallest version that fits, by bytes", () => {
    expect(QR_QUIET_ZONE).toBe(4);
    expect(qrMatrix("A".repeat(14)).length).toBe(21);
    expect(qrMatrix("A".repeat(15)).length).toBe(25);
    expect(qrMatrix("A".repeat(26)).length).toBe(25);
    expect(qrMatrix("A".repeat(27)).length).toBe(29);
    expect(qrMatrix("A".repeat(42)).length).toBe(29);
    expect(qrMatrix("A".repeat(43)).length).toBe(33);
    expect(qrMatrix("A".repeat(62)).length).toBe(33);
    expect(() => qrMatrix("A".repeat(63))).toThrow(new Error(TOO_LONG));
  });

  test("counts UTF-8 bytes, not characters", () => {
    expect(qrMatrix("é".repeat(7)).length).toBe(21); // 14 bytes
    expect(qrMatrix("é".repeat(8)).length).toBe(25); // 16 bytes
    expect(() => qrMatrix("é".repeat(32))).toThrow(new Error(TOO_LONG)); // 64 bytes
    expect(readQr(qrMatrix("Zoë-Ωmega"))).toBe("Zoë-Ωmega");
  });
});

describe("fixed patterns", () => {
  for (const text of ["TTC-ICT001", "T".repeat(30)]) {
    test(`are present for ${text.length} characters`, () => {
      const m = qrMatrix(text);
      const size = m.length;
      const v = versionOf(m);
      const finder = (r0: number, c0: number) => {
        for (let r = 0; r < 7; r++)
          for (let c = 0; c < 7; c++) {
            const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
            expect(m[r0 + r]![c0 + c]).toBe(ring !== 2);
          }
      };
      finder(0, 0);
      finder(0, size - 7);
      finder(size - 7, 0);
      for (let i = 8; i < size - 8; i++) {
        expect(m[6]![i]).toBe(i % 2 === 0);
        expect(m[i]![6]).toBe(i % 2 === 0);
      }
      expect(m[4 * v + 9]![8]).toBe(true);
      if (v >= 2) {
        const mid = 4 * v + 10;
        for (let dr = -2; dr <= 2; dr++)
          for (let dc = -2; dc <= 2; dc++) expect(m[mid + dr]![mid + dc]).toBe(Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
      }
    });
  }
});

describe("format bits read back", () => {
  test("both copies equal formatBits for the chosen mask", () => {
    for (const text of ["TTC-ICT001", "T".repeat(30), "A".repeat(62), "A".repeat(20)]) {
      const m = qrMatrix(text);
      const size = m.length;
      const bit = (r: number, c: number) => (m[r]![c] ? "1" : "0");
      const one: [number, number][] = [];
      for (let c = 0; c <= 5; c++) one.push([8, c]);
      one.push([8, 7], [8, 8], [7, 8]);
      for (let r = 5; r >= 0; r--) one.push([r, 8]);
      const two: [number, number][] = [];
      for (let r = size - 1; r >= size - 7; r--) two.push([r, 8]);
      for (let c = size - 8; c < size; c++) two.push([8, c]);
      const a = one.map(([r, c]) => bit(r, c)).join("");
      const b = two.map(([r, c]) => bit(r, c)).join("");
      expect(b).toBe(a);
      const masks = [0, 1, 2, 3, 4, 5, 6, 7].filter((k) => formatBits("M", k) === a);
      expect(masks.length).toBe(1);
      expect(qrMatrixWithMask(text, masks[0]!)).toEqual(m);
    }
  });
});

describe("round trip", () => {
  for (const text of ["TTC-ICT001", "ttc-ict001", "SITE-PC-0042", "A".repeat(62), "", "x"]) {
    test(`reads back ${text.length} characters`, () => {
      expect(readQr(qrMatrix(text))).toBe(text);
    });
  }

  test("reads back under every mask and every version", () => {
    for (const text of ["T1", "A".repeat(20), "B".repeat(40), "C".repeat(62)]) {
      for (let k = 0; k < 8; k++) expect(readQr(qrMatrixWithMask(text, k))).toBe(text);
    }
  });
});

describe("mask choice", () => {
  test("the chosen mask has the lowest penalty", () => {
    for (const s of ["TTC-ICT001", "SITE-PC-0042", "A".repeat(30), "A".repeat(62)]) {
      const best = qrPenalty(qrMatrix(s));
      for (let k = 0; k < 8; k++) expect(best).toBeLessThanOrEqual(qrPenalty(qrMatrixWithMask(s, k)));
    }
  });

  test("scores a plain stripe pattern by the four rules", () => {
    // All light 3x3: N1 runs (3 rows + 3 cols of length 3, no penalty), N2 four blocks of 3, N4 fully light is 10 steps of 10.
    const light = Array.from({ length: 3 }, () => [false, false, false]);
    expect(qrPenalty(light)).toBe(4 * 3 + 100);
  });
});

describe("links on a screen", () => {
  test("read back at every size up to 180 bytes, and refuse more", () => {
    for (const [length, version] of [[62, 4], [63, 5], [84, 5], [85, 6], [106, 6], [107, 7], [122, 7], [123, 8], [152, 8], [153, 9], [180, 9]] as const) {
      const text = "https://assets.example/".padEnd(length, "x7");
      const matrix = qrLink(text);
      expect(versionOf(matrix)).toBe(version);
      expect(readQr(matrix)).toBe(text);
    }
    expect(() => qrLink("x".repeat(181))).toThrow("This link is too long for a QR code.");
  });

  test("a short link is the same code a label would have", () => {
    expect(qrLink("LAB1-0001")).toEqual(qrMatrix("LAB1-0001"));
  });

  test("carry the standard's version bits in both places", () => {
    for (const [length, bits] of [[110, "000111110010010100"], [140, "001000010110111100"], [170, "001001101010011001"]] as const) {
      const m = qrLink("x".repeat(length));
      const one: string[] = [];
      const two: string[] = [];
      for (let i = 17; i >= 0; i--) {
        one.push(m[Math.floor(i / 3)]![m.length - 11 + (i % 3)] ? "1" : "0");
        two.push(m[m.length - 11 + (i % 3)]![Math.floor(i / 3)] ? "1" : "0");
      }
      expect(one.join("")).toBe(bits);
      expect(two.join("")).toBe(bits);
    }
  });
});
