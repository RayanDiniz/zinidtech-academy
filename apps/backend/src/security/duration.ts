const UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };

/** "15m" -> 900. Aceita s, m, h, d. Devolve null se o formato for inválido ou o valor for zero. */
export function parseDuration(value: string): number | null {
  const m = /^(\d{1,6})([smhd])$/.exec(value.trim());
  if (m === null) return null;
  const seconds = Number(m[1]) * (UNITS[m[2] as string] as number);
  return seconds > 0 ? seconds : null;
}
