import { deflateSync } from 'node:zlib';
import { HELVETICA_BOLD_WIDTHS, HELVETICA_WIDTHS } from './helvetica-metrics.ts';
import { encodeQr } from './qr.ts';

/**
 * Gerador do PDF do certificado, sem dependências: A4 paisagem, fontes padrão Helvetica (não embutidas), QR Code vetorial.
 * Só desenha o que recebe: não inventa dados da empresa (sem CNPJ, assinatura ou carimbo).
 */

export interface CertificatePdfInput {
  code: string;
  holderName: string;
  courseTitle: string;
  workloadHours: number;
  completedAt: Date;
  issuedAt: Date;
  /** Endereço público de validação (vai no QR Code e no texto). */
  validationUrl: string;
}

const W = 841.89;
const H = 595.28;
const RED = '0.890 0.149 0.212';
const INK = '0.063 0.067 0.078';
const MUTED = '0.322 0.322 0.357';

// cp1252: caracteres de 0x80 a 0x9F que não existem em Latin-1.
const CP1252_HIGH: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c,
  0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b,
  0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

/** Texto -> bytes WinAnsi. O que não existe na fonte perde o acento (NFD) ou vira "?"; nunca quebra o PDF. */
export function toWinAnsi(text: string): number[] {
  const out: number[] = [];
  for (const ch of text.normalize('NFC')) {
    const cp = ch.codePointAt(0) as number;
    if (cp >= 32 && cp <= 126) out.push(cp);
    else if (cp >= 0xa0 && cp <= 0xff) out.push(cp);
    else if (CP1252_HIGH[cp] !== undefined) out.push(CP1252_HIGH[cp] as number);
    else {
      const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
      const b = base.codePointAt(0) as number;
      out.push(base.length === 1 && b >= 32 && b <= 126 ? b : 63);
    }
  }
  return out;
}

/** Largura em pontos de um texto (bytes WinAnsi) no tamanho `size`. */
export function textWidth(bytes: readonly number[], size: number, bold: boolean): number {
  const t = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  return (bytes.reduce((s, b) => s + (b >= 32 ? (t[b - 32] ?? 0) : 0), 0) * size) / 1000;
}

const pdfString = (bytes: readonly number[]): string =>
  '(' + bytes.map((b) => (b === 0x28 || b === 0x29 || b === 0x5c ? `\\${String.fromCharCode(b)}` : b >= 32 && b <= 126 ? String.fromCharCode(b) : `\\${b.toString(8).padStart(3, '0')}`)).join('') + ')';

/** Quebra em linhas (por palavras) para caber em `maxWidth`. Palavra maior que a linha fica sozinha. */
export function wrap(text: string, size: number, bold: boolean, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = line === '' ? word : `${line} ${word}`;
    if (line !== '' && textWidth(toWinAnsi(candidate), size, bold) > maxWidth) {
      lines.push(line);
      line = word;
    } else line = candidate;
  }
  if (line !== '') lines.push(line);
  return lines;
}

/** Maior tamanho (entre max e min) em que o texto cabe numa linha; se nem no mínimo couber, quebra em linhas no mínimo. */
function fit(text: string, bold: boolean, maxWidth: number, maxSize: number, minSize: number): { size: number; lines: string[] } {
  for (let s = maxSize; s >= minSize; s -= 1) if (textWidth(toWinAnsi(text), s, bold) <= maxWidth) return { size: s, lines: [text] };
  return { size: minSize, lines: wrap(text, minSize, bold, maxWidth) };
}

const num = (n: number): string => (Math.round(n * 100) / 100).toString();
const dateBr = (d: Date): string => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' });

class Page {
  readonly ops: string[] = [];
  text(t: string, x: number, y: number, size: number, o: { bold?: boolean; color?: string; align?: 'left' | 'center' | 'right'; spacing?: number } = {}): void {
    const bytes = toWinAnsi(t);
    const spacing = o.spacing ?? 0;
    const w = textWidth(bytes, size, o.bold === true) + spacing * Math.max(0, bytes.length - 1);
    const px = o.align === 'center' ? x - w / 2 : o.align === 'right' ? x - w : x;
    this.ops.push(`BT /${o.bold === true ? 'F2' : 'F1'} ${num(size)} Tf ${o.color ?? INK} rg ${num(spacing)} Tc ${num(px)} ${num(y)} Td ${pdfString(bytes)} Tj ET`);
  }
  rect(x: number, y: number, w: number, h: number, o: { fill?: string; stroke?: string; lineWidth?: number }): void {
    if (o.fill !== undefined) this.ops.push(`${o.fill} rg ${num(x)} ${num(y)} ${num(w)} ${num(h)} re f`);
    if (o.stroke !== undefined) this.ops.push(`${o.stroke} RG ${num(o.lineWidth ?? 1)} w ${num(x)} ${num(y)} ${num(w)} ${num(h)} re S`);
  }
  line(x1: number, y1: number, x2: number, y2: number, color: string, width: number): void {
    this.ops.push(`${color} RG ${num(width)} w ${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S`);
  }
}

/** QR Code vetorial com zona de silêncio de 4 módulos; (x, y) é o canto inferior esquerdo da área total. */
function drawQr(page: Page, text: string, x: number, y: number, total: number): void {
  const m = encodeQr(text);
  const quiet = 4;
  const cell = total / (m.length + 2 * quiet);
  page.rect(x, y, total, total, { fill: '1 1 1' });
  page.ops.push(`${INK} rg`);
  for (let row = 0; row < m.length; row++) {
    const cells = m[row] as boolean[];
    for (let col = 0; col < cells.length; col++) {
      if (!cells[col]) continue;
      let end = col;
      while (end + 1 < cells.length && cells[end + 1]) end++;
      page.ops.push(`${num(x + (quiet + col) * cell)} ${num(y + total - (quiet + row + 1) * cell)} ${num((end - col + 1) * cell)} ${num(cell)} re f`);
      col = end;
    }
  }
}

export function buildCertificatePdf(input: CertificatePdfInput): Uint8Array {
  const p = new Page();
  const cx = W / 2;
  p.rect(18, 18, W - 36, H - 36, { stroke: RED, lineWidth: 3 });
  p.rect(26, 26, W - 52, H - 52, { stroke: INK, lineWidth: 0.6 });

  p.text('ZINIDTECH ACADEMY', cx, 505, 15, { bold: true, color: RED, align: 'center', spacing: 4 });
  p.text('CERTIFICADO DE CONCLUSÃO', cx, 462, 34, { bold: true, align: 'center' });
  p.text('Curso livre de capacitação', cx, 438, 12, { color: MUTED, align: 'center' });
  p.line(cx - 60, 424, cx + 60, 424, RED, 1.5);

  p.text('Certificamos que', cx, 396, 13, { color: MUTED, align: 'center' });
  const name = fit(input.holderName, true, 640, 32, 16);
  let y = 362;
  for (const l of name.lines) {
    p.text(l, cx, y, name.size, { bold: true, align: 'center' });
    y -= name.size + 4;
  }
  y -= 8;
  p.text('concluiu o curso livre de capacitação', cx, y, 13, { color: MUTED, align: 'center' });
  y -= 32;
  const course = fit(input.courseTitle, true, 660, 24, 14);
  for (const l of course.lines) {
    p.text(l, cx, y, course.size, { bold: true, color: RED, align: 'center' });
    y -= course.size + 4;
  }
  y -= 6;
  p.text(`com carga horária de ${input.workloadHours} ${input.workloadHours === 1 ? 'hora' : 'horas'}`, cx, y, 13, { align: 'center' });
  y -= 24;
  p.text(`Concluído em ${dateBr(input.completedAt)}  ·  Emitido em ${dateBr(input.issuedAt)}`, cx, y, 12, { color: MUTED, align: 'center' });

  // Rodapé: código e validação à esquerda, QR Code à direita.
  p.text(`Código: ${input.code}`, 52, 118, 13, { bold: true });
  p.text('Para conferir a autenticidade, acesse:', 52, 100, 10, { color: MUTED });
  p.text(input.validationUrl, 52, 86, 10.5, { bold: true });
  const notice = wrap('Curso livre de capacitação profissional. Este certificado não equivale a diploma de curso técnico ou de graduação reconhecido pelo MEC.', 8.5, false, 520);
  notice.forEach((l, i) => p.text(l, 52, 60 - i * 11, 8.5, { color: MUTED }));
  drawQr(p, input.validationUrl, W - 52 - 104, 52, 104);
  p.text('Escaneie para validar', W - 52 - 52, 44, 8, { color: MUTED, align: 'center' });

  return assemble(p.ops.join('\n'), input);
}

function assemble(content: string, input: CertificatePdfInput): Uint8Array {
  const stream = deflateSync(Buffer.from(content, 'latin1'));
  const pdfDate = (d: Date): string => `D:${d.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;
  const info = (s: string): string => pdfString(toWinAnsi(s));
  const objects: (string | Buffer)[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>`,
    Buffer.concat([Buffer.from(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'), stream, Buffer.from('\nendstream', 'latin1')]),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Title ${info(`Certificado ${input.code} - ZinidTech Academy`)} /Author ${info('ZinidTech Academy')} /Producer ${info('ZinidTech Academy')} /CreationDate (${pdfDate(input.issuedAt)}) >>`,
  ];
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets: number[] = [];
  let pos = (parts[0] as Buffer).length;
  objects.forEach((o, i) => {
    offsets.push(pos);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), typeof o === 'string' ? Buffer.from(o, 'latin1') : o, Buffer.from('\nendobj\n', 'latin1')]);
    parts.push(b);
    pos += b.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${pos}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}
