/**
 * Gerador de QR Code (ISO/IEC 18004), sem dependências: modo bytes (UTF-8), correção de erro M, versões 1 a 10.
 * Cobre URLs de até 213 bytes, mais que o necessário para o endereço de validação do certificado.
 * A leitura do resultado foi conferida com um leitor de QR (OpenCV) fora do projeto; ver docs/CERTIFICATES.md.
 */

/** [bytes de dados, bytes de correção por bloco, blocos curtos, blocos longos (1 byte de dados a mais)] — nível M. */
const M_BLOCKS: Record<number, readonly [number, number, number, number]> = {
  1: [16, 10, 1, 0],
  2: [28, 16, 1, 0],
  3: [44, 26, 1, 0],
  4: [32, 18, 2, 0],
  5: [43, 24, 2, 0],
  6: [27, 16, 4, 0],
  7: [31, 18, 4, 0],
  8: [38, 22, 2, 2],
  9: [36, 22, 3, 2],
  10: [43, 26, 4, 1],
};
const ALIGN: Record<number, readonly number[]> = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};
const EC_LEVEL_M_BITS = 0;
export const MAX_QR_BYTES = 213;

// --- Aritmética de Reed-Solomon em GF(256), polinômio 0x11D -------------------------------------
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
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255] as number;
}
const mul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : (EXP[(LOG[a] as number) + (LOG[b] as number)] as number));

function generator(degree: number): number[] {
  let g = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] = (next[j] as number) ^ (g[j] as number);
      next[j + 1] = (next[j + 1] as number) ^ mul(g[j] as number, EXP[i] as number);
    }
    g = next;
  }
  return g; // coeficientes do termo de maior grau ao menor (o primeiro é 1)
}

/** Resto da divisão da mensagem por g(x): os bytes de correção. */
export function reedSolomon(data: readonly number[], ecLen: number): number[] {
  const g = generator(ecLen);
  const rem = new Array<number>(ecLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ (rem.shift() as number);
    rem.push(0);
    for (let i = 0; i < ecLen; i++) rem[i] = (rem[i] as number) ^ mul(g[i + 1] as number, factor);
  }
  return rem;
}

const bit = (v: number, i: number): boolean => ((v >>> i) & 1) === 1;

function dataCodewords(version: number): number {
  const [d, , s, l] = M_BLOCKS[version] as readonly [number, number, number, number];
  return d * s + (d + 1) * l;
}

/** Monta os bytes finais (dados + correção, entrelaçados). */
export function buildCodewords(payload: Uint8Array, version: number): number[] {
  const total = dataCodewords(version);
  const countBits = version <= 9 ? 8 : 16;
  const bits: number[] = [];
  const push = (value: number, n: number): void => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(payload.length, countBits);
  for (const b of payload) push(b, 8);
  push(0, Math.min(4, total * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < total; pad ^= 0xec ^ 0x11) data.push(pad);

  const [d, ec, shortBlocks, longBlocks] = M_BLOCKS[version] as readonly [number, number, number, number];
  const blocks: { data: number[]; ec: number[] }[] = [];
  let pos = 0;
  for (let b = 0; b < shortBlocks + longBlocks; b++) {
    const len = b < shortBlocks ? d : d + 1;
    const part = data.slice(pos, pos + len);
    pos += len;
    blocks.push({ data: part, ec: reedSolomon(part, ec) });
  }
  const out: number[] = [];
  for (let i = 0; i < d + 1; i++) for (const b of blocks) if (i < b.data.length) out.push(b.data[i] as number);
  for (let i = 0; i < ec; i++) for (const b of blocks) out.push(b.ec[i] as number);
  return out;
}

class Matrix {
  readonly size: number;
  readonly dark: boolean[][];
  readonly fn: boolean[][];
  constructor(size: number) {
    this.size = size;
    this.dark = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    this.fn = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  }
  setFn(x: number, y: number, v: boolean): void {
    (this.dark[y] as boolean[])[x] = v;
    (this.fn[y] as boolean[])[x] = true;
  }
}

function drawFunctionPatterns(m: Matrix, version: number): void {
  const n = m.size;
  for (let i = 0; i < n; i++) {
    m.setFn(6, i, i % 2 === 0);
    m.setFn(i, 6, i % 2 === 0);
  }
  const finder = (cx: number, cy: number): void => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && x < n && y >= 0 && y < n) m.setFn(x, y, dist !== 2 && dist !== 4);
      }
    }
  };
  finder(3, 3);
  finder(n - 4, 3);
  finder(3, n - 4);
  const pos = ALIGN[version] as readonly number[];
  for (const cy of pos) {
    for (const cx of pos) {
      const onFinder = (cx === 6 && cy === 6) || (cx === 6 && cy === n - 7) || (cx === n - 7 && cy === 6);
      if (onFinder) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) m.setFn(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  drawFormat(m, 0); // reserva as áreas; é redesenhado com a máscara escolhida
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      m.setFn(a, b, bit(bits, i));
      m.setFn(b, a, bit(bits, i));
    }
  }
}

function drawFormat(m: Matrix, mask: number): void {
  const n = m.size;
  const data = (EC_LEVEL_M_BITS << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  for (let i = 0; i <= 5; i++) m.setFn(8, i, bit(bits, i));
  m.setFn(8, 7, bit(bits, 6));
  m.setFn(8, 8, bit(bits, 7));
  m.setFn(7, 8, bit(bits, 8));
  for (let i = 9; i < 15; i++) m.setFn(14 - i, 8, bit(bits, i));
  for (let i = 0; i < 8; i++) m.setFn(n - 1 - i, 8, bit(bits, i));
  for (let i = 8; i < 15; i++) m.setFn(8, n - 15 + i, bit(bits, i));
  m.setFn(8, n - 8, true); // módulo escuro fixo
}

function placeData(m: Matrix, codewords: readonly number[]): void {
  const n = m.size;
  let i = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? n - 1 - vert : vert;
        if (!(m.fn[y] as boolean[])[x] && i < codewords.length * 8) {
          (m.dark[y] as boolean[])[x] = bit(codewords[i >>> 3] as number, 7 - (i & 7));
          i++;
        }
      }
    }
  }
}

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function applyMask(m: Matrix, mask: number): void {
  const f = MASKS[mask] as (x: number, y: number) => boolean;
  for (let y = 0; y < m.size; y++) for (let x = 0; x < m.size; x++) if (!(m.fn[y] as boolean[])[x] && f(x, y)) (m.dark[y] as boolean[])[x] = !(m.dark[y] as boolean[])[x];
}

function penalty(dark: boolean[][]): number {
  const n = dark.length;
  const at = (x: number, y: number): boolean => (dark[y] as boolean[])[x] as boolean;
  let score = 0;
  // N1: sequências de 5 ou mais módulos iguais; N3: padrão parecido com o localizador.
  const finderLike = [true, false, true, true, true, false, true, false, false, false, false];
  const reversed = [...finderLike].reverse();
  for (const horizontal of [true, false]) {
    for (let a = 0; a < n; a++) {
      const line: boolean[] = [];
      for (let b = 0; b < n; b++) line.push(horizontal ? at(b, a) : at(a, b));
      let run = 1;
      for (let b = 1; b <= n; b++) {
        if (b < n && line[b] === line[b - 1]) run++;
        else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      for (let b = 0; b + 11 <= n; b++) {
        const w = line.slice(b, b + 11);
        if (w.every((v, i) => v === finderLike[i]) || w.every((v, i) => v === reversed[i])) score += 40;
      }
    }
  }
  // N2: blocos 2x2 da mesma cor.
  for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) if (at(x, y) === at(x + 1, y) && at(x, y) === at(x, y + 1) && at(x, y) === at(x + 1, y + 1)) score += 3;
  // N4: proporção de módulos escuros.
  const darkCount = dark.reduce((s, row) => s + row.filter(Boolean).length, 0);
  const k = Math.ceil(Math.abs(darkCount * 20 - n * n * 10) / (n * n)) - 1;
  return score + Math.max(0, k) * 10;
}

/** Devolve a matriz de módulos (true = escuro), sem a zona de silêncio. */
export function encodeQr(text: string): boolean[][] {
  const payload = new TextEncoder().encode(text);
  if (payload.length > MAX_QR_BYTES) throw new Error('texto grande demais para o gerador de QR Code');
  let version = 1;
  for (; version <= 10; version++) {
    const overhead = 4 + (version <= 9 ? 8 : 16);
    if (payload.length * 8 + overhead <= dataCodewords(version) * 8) break;
  }
  if (version > 10) throw new Error('texto grande demais para o gerador de QR Code');
  const codewords = buildCodewords(payload, version);
  let best: Matrix | null = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const m = new Matrix(17 + 4 * version);
    drawFunctionPatterns(m, version);
    placeData(m, codewords);
    applyMask(m, mask);
    drawFormat(m, mask);
    const s = penalty(m.dark);
    if (s < bestScore) {
      best = m;
      bestScore = s;
    }
  }
  return (best as Matrix).dark;
}
