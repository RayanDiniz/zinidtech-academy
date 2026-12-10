/**
 * Embaralhamento determinístico: a mesma tentativa sempre vê a mesma ordem (recarregar a página não muda),
 * e tentativas diferentes veem ordens diferentes. A semente é o id da tentativa (UUID aleatório do servidor).
 * Não precisa ser criptográfico: o objetivo é variar a ordem entre tentativas, não esconder um segredo.
 * O conteúdo da prova é travado depois da primeira tentativa, então a ordem derivada nunca fica inconsistente.
 */
function seedFrom(text: string): number {
  // xmur3
  let h = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates sobre uma cópia; a lista original não é alterada. */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  const rand = mulberry32(seedFrom(seed));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const a = out[i] as T;
    out[i] = out[j] as T;
    out[j] = a;
  }
  return out;
}
