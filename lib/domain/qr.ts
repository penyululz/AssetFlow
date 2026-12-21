/**
 * QR code encoder (ISO/IEC 18004): byte mode, error-correction level M. Labels use versions 1 to 4 (62 bytes at most),
 * which stay readable when printed small. Links shown on a screen may use versions up to 9 (180 bytes).
 * Pure functions, no I/O. The matrix has the modules only; the printer adds the quiet zone (QR_QUIET_ZONE modules).
 */

export const QR_QUIET_ZONE = 4;

const TOO_LONG = "Text is too long for a QR label (62 bytes at most).";

/** Level M block structure: total data codewords, error-correction codewords per block, and the block count. */
const VERSIONS = [
  { data: 16, ec: 10, blocks: 1 },
  { data: 28, ec: 16, blocks: 1 },
  { data: 44, ec: 26, blocks: 1 },
  { data: 64, ec: 18, blocks: 2 },
  { data: 86, ec: 24, blocks: 2 },
  { data: 108, ec: 16, blocks: 4 },
  { data: 124, ec: 18, blocks: 4 },
  { data: 154, ec: 22, blocks: 4 },
  { data: 182, ec: 22, blocks: 5 },
] as const;

// ---- GF(256), primitive polynomial 0x11D ----

const EXP = new Array<number>(512).fill(0);
const LOG = new Array<number>(256).fill(0);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!;
}

/** The error-correction codewords for one block: the remainder of data(x)*x^ec divided by the generator. */
export function rsEncode(data: number[], ecCount: number): number[] {
  let gen = [1];
  for (let i = 0; i < ecCount; i++) {
    const next = new Array<number>(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j]! ^= gen[j]!;
      next[j + 1]! ^= gfMul(gen[j]!, EXP[i]!);
    }
    gen = next;
  }
  const rem = new Array<number>(ecCount).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem[0]!;
    rem.shift();
    rem.push(0);
    for (let i = 0; i < ecCount; i++) rem[i]! ^= gfMul(gen[i + 1]!, factor);
  }
  return rem;
}

// ---- Format information ----

/** The 15 format bits (5 data bits, 10 BCH bits, masked with 101010000010010) as a string, first bit first. */
export function formatBits(level: "M", mask: number): string {
  if (level !== "M" || !Number.isInteger(mask) || mask < 0 || mask > 7) throw new Error("Unsupported format.");
  const data = mask; // level M is 00
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  return bits.toString(2).padStart(15, "0");
}

// ---- Matrix construction ----

type Grid = { size: number; dark: boolean[][]; fn: boolean[][] };

function utf8(text: string): number[] {
  return Array.from(new TextEncoder().encode(text));
}

function dataCodewords(bytes: number[], version: number): number[] {
  const capacity = VERSIONS[version - 1]!.data;
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, 8);
  for (const b of bytes) push(b, 8);
  const room = capacity * 8;
  push(0, Math.min(4, room - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const words: number[] = [];
  for (let i = 0; i < bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xec; words.length < capacity; pad = pad === 0xec ? 0x11 : 0xec) words.push(pad);
  return words;
}

/** Split into blocks, add each block's error-correction codewords, and interleave data then error correction. */
function interleave(data: number[], version: number): number[] {
  const { ec, blocks } = VERSIONS[version - 1]!;
  // When the words do not divide evenly, the last blocks are one longer.
  const per = Math.floor(data.length / blocks);
  const short = blocks - (data.length % blocks);
  const dataBlocks: number[][] = [];
  for (let b = 0, at = 0; b < blocks; b++) dataBlocks.push(data.slice(at, (at += per + (b < short ? 0 : 1))));
  const ecBlocks = dataBlocks.map((block) => rsEncode(block, ec));
  const out: number[] = [];
  for (let i = 0; i <= per; i++) for (const block of dataBlocks) if (i < block.length) out.push(block[i]!);
  for (let i = 0; i < ec; i++) for (const block of ecBlocks) out.push(block[i]!);
  return out;
}

function baseGrid(version: number): Grid {
  const size = 17 + 4 * version;
  const dark = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fn = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (r: number, c: number, value: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    dark[r]![c] = value;
    fn[r]![c] = true;
  };
  // Timing patterns first, so the finders and alignment pattern overwrite them where they meet.
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  // Finder patterns with their separators.
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let dr = -1; dr <= 7; dr++)
      for (let dc = -1; dc <= 7; dc++) {
        const ring = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        set(r0! + dr, c0! + dc, ring <= 3 && ring !== 2);
      }
  }
  // Alignment patterns: one for versions 2 to 6, a grid of three by three without its finder corners for 7 to 9.
  const last = size - 7;
  const centres = version === 1 ? [] : version < 7 ? [6, last] : [6, (last + 6) / 2, last];
  for (const r of centres)
    for (const c of centres) {
      if ((r === 6 && c === 6) || (r === 6 && c === last) || (r === last && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++)
        for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  // Version information, twice, from version 7.
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const on = ((bits >>> i) & 1) === 1;
      set(Math.floor(i / 3), size - 11 + (i % 3), on);
      set(size - 11 + (i % 3), Math.floor(i / 3), on);
    }
  }
  // Reserve the format areas (drawn later) and set the dark module.
  for (let i = 0; i < 9; i++) {
    if (i === 6) continue; // the timing pattern runs through here
    set(8, i, false);
    set(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    set(8, size - 1 - i, false);
    set(size - 1 - i, 8, false);
  }
  set(size - 8, 8, true);
  return { size, dark, fn };
}

/** Place the codeword bits in two-column strips from the right, upward then downward, skipping column 6. */
function placeData(grid: Grid, words: number[], remainder: number) {
  const { size, dark, fn } = grid;
  const bits: boolean[] = [];
  for (const w of words) for (let i = 7; i >= 0; i--) bits.push(((w >>> i) & 1) === 1);
  for (let i = 0; i < remainder; i++) bits.push(false);
  let n = 0;
  let up = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col = 5;
    for (let step = 0; step < size; step++) {
      const row = up ? size - 1 - step : step;
      for (const c of [col, col - 1]) {
        if (!fn[row]![c]) dark[row]![c] = n < bits.length ? bits[n++]! : false;
      }
    }
    up = !up;
  }
}

function maskApplies(mask: number, i: number, j: number): boolean {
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
}

function maskedMatrix(grid: Grid, mask: number): boolean[][] {
  const { size, dark, fn } = grid;
  const m = dark.map((row, r) => row.map((v, c) => (fn[r]![c] ? v : v !== maskApplies(mask, r, c))));
  const bits = formatBits("M", mask);
  const bit = (i: number) => bits[14 - i] === "1"; // i counts from the last bit
  const put = (r: number, c: number, v: boolean) => {
    m[r]![c] = v;
  };
  for (let i = 0; i <= 5; i++) put(i, 8, bit(i));
  put(7, 8, bit(6));
  put(8, 8, bit(7));
  put(8, 7, bit(8));
  for (let i = 9; i <= 14; i++) put(8, 14 - i, bit(i));
  for (let i = 0; i <= 7; i++) put(8, size - 1 - i, bit(i));
  for (let i = 8; i <= 14; i++) put(size - 15 + i, 8, bit(i));
  put(size - 8, 8, true);
  return m;
}

function build(text: string, highest = 4): { grid: Grid } {
  const bytes = utf8(text);
  const version = VERSIONS.findIndex((v) => bytes.length <= v.data - 2) + 1;
  if (version === 0 || version > highest) throw new Error(highest === 4 ? TOO_LONG : "This link is too long for a QR code.");
  const grid = baseGrid(version);
  placeData(grid, interleave(dataCodewords(bytes, version), version), version === 1 || version > 6 ? 0 : 7);
  return { grid };
}

/** The modules of the code for the text, without the quiet zone. True is dark. */
export const qrMatrix = (text: string) => bestMatrix(build(text).grid);

/** The same for a link shown on a screen, which may be longer than a label: 180 bytes at most. */
export const qrLink = (text: string) => bestMatrix(build(text, VERSIONS.length).grid);

function bestMatrix(grid: Grid): boolean[][] {
  let best: boolean[][] = [];
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const m = maskedMatrix(grid, mask);
    const score = qrPenalty(m);
    if (score < bestScore) {
      best = m;
      bestScore = score;
    }
  }
  return best;
}

/** The same code with one named mask (0 to 7). Used by the tests. */
export function qrMatrixWithMask(text: string, mask: number): boolean[][] {
  if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new Error("Mask must be 0 to 7.");
  return maskedMatrix(build(text).grid, mask);
}

// ---- Mask penalty (N1 = 3, N2 = 3, N3 = 40, N4 = 10) ----

export function qrPenalty(matrix: boolean[][]): number {
  const size = matrix.length;
  let score = 0;
  const lines: boolean[][] = [];
  for (let i = 0; i < size; i++) {
    lines.push(matrix[i]!);
    lines.push(matrix.map((row) => row[i]!));
  }
  const P1 = [true, false, true, true, true, false, true, false, false, false, false];
  const P2 = [...P1].reverse();
  for (const line of lines) {
    // N1: runs of five or more of one colour.
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    // N3: 1:1:3:1:1 finder-like patterns with four light modules on a side.
    for (let i = 0; i + 11 <= size; i++) {
      if (P1.every((v, k) => line[i + k] === v)) score += 40;
      if (P2.every((v, k) => line[i + k] === v)) score += 40;
    }
  }
  // N2: 2x2 blocks of one colour.
  for (let r = 0; r + 1 < size; r++)
    for (let c = 0; c + 1 < size; c++) {
      const v = matrix[r]![c];
      if (matrix[r]![c + 1] === v && matrix[r + 1]![c] === v && matrix[r + 1]![c + 1] === v) score += 3;
    }
  // N4: distance of the dark share from 50 percent, in steps of 5 percent.
  let dark = 0;
  for (const row of matrix) for (const v of row) if (v) dark++;
  const total = size * size;
  score += 10 * Math.floor(Math.abs(dark * 100 - total * 50) / (total * 5));
  return score;
}
