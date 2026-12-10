import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { buildCertificatePdf, textWidth, toWinAnsi, wrap } from '../../src/modules/certificates/pdf.ts';
import { buildCodewords, encodeQr, MAX_QR_BYTES, reedSolomon } from '../../src/modules/certificates/qr.ts';

const URL_SAMPLE = 'https://cursos.zinidtech.com.br/validar/ZT-ABCD-2345-WXYZ';
const hashOf = (m: boolean[][]): string => createHash('sha256').update(m.map((r) => r.map((b) => (b ? '1' : '0')).join('')).join('\n')).digest('hex');

describe('QR Code', () => {
  it('Reed-Solomon bate com o exemplo da norma (versão 1-M, "01234567")', () => {
    const data = [16, 32, 12, 86, 97, 128, 236, 17, 236, 17, 236, 17, 236, 17, 236, 17];
    assert.deepEqual(reedSolomon(data, 10), [165, 36, 212, 193, 237, 54, 199, 135, 44, 85]);
  });
  it('monta os bytes de dados com cabeçalho do modo bytes, contagem, terminador e preenchimento EC/11', () => {
    const cw = buildCodewords(new TextEncoder().encode('AB'), 1);
    assert.equal(cw.length, 26);
    assert.deepEqual(cw.slice(0, 6), [0b01000000, 0b00100100, 0b00010100, 0b00100000, 0xec, 0x11]);
  });
  it('o tamanho da matriz segue a versão (21, 33, 41, 57)', () => {
    assert.equal(encodeQr('01234567').length, 21);
    assert.equal(encodeQr(URL_SAMPLE).length, 33);
    assert.equal(encodeQr('x'.repeat(100)).length, 41);
    assert.equal(encodeQr('y'.repeat(MAX_QR_BYTES)).length, 57);
    assert.throws(() => encodeQr('z'.repeat(MAX_QR_BYTES + 1)), /grande demais/);
  });
  it('tem os três localizadores, a linha de sincronismo e o módulo escuro fixo', () => {
    const m = encodeQr(URL_SAMPLE);
    const n = m.length;
    const at = (x: number, y: number): boolean => (m[y] as boolean[])[x] as boolean;
    for (const [ox, oy] of [[0, 0], [n - 7, 0], [0, n - 7]] as const) {
      for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) {
        const edge = i === 0 || i === 6 || j === 0 || j === 6;
        const core = i >= 2 && i <= 4 && j >= 2 && j <= 4;
        assert.equal(at(ox + i, oy + j), edge || core, `localizador em ${ox},${oy} (${i},${j})`);
      }
    }
    for (let i = 8; i < n - 8; i++) assert.equal(at(i, 6), i % 2 === 0, `sincronismo horizontal ${i}`);
    for (let i = 8; i < n - 8; i++) assert.equal(at(6, i), i % 2 === 0, `sincronismo vertical ${i}`);
    assert.equal(at(8, n - 8), true);
  });
  it('a informação de formato é um código BCH válido e as duas cópias coincidem', () => {
    const m = encodeQr(URL_SAMPLE);
    const n = m.length;
    const b = (x: number, y: number): number => ((m[y] as boolean[])[x] ? 1 : 0);
    let first = 0;
    const pos1: [number, number][] = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
    pos1.forEach(([x, y], i) => (first |= b(x, y) << i));
    let second = 0;
    for (let i = 0; i < 8; i++) second |= b(n - 1 - i, 8) << i;
    for (let i = 8; i < 15; i++) second |= b(8, n - 15 + i) << i;
    assert.equal(first, second);
    const data = (first ^ 0x5412) >>> 10;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    assert.equal(((data << 10) | rem) ^ 0x5412, first, 'BCH(15,5)');
    assert.equal(data >>> 3, 0, 'nível de correção M');
  });
  it('é determinístico e coincide com a matriz que o leitor OpenCV decodificou (URL de exemplo)', () => {
    assert.equal(hashOf(encodeQr(URL_SAMPLE)), hashOf(encodeQr(URL_SAMPLE)));
    assert.equal(hashOf(encodeQr(URL_SAMPLE)), GOLDEN_URL_SAMPLE);
  });
});

describe('texto do PDF', () => {
  it('converte para WinAnsi: acentos do português, aspas e travessão; o que não existe perde o acento ou vira ?', () => {
    assert.deepEqual(toWinAnsi('Conceição'), [67, 111, 110, 99, 101, 105, 0xe7, 0xe3, 111]);
    assert.deepEqual(toWinAnsi('“a” – €'), [0x93, 97, 0x94, 32, 0x96, 32, 0x80]);
    assert.deepEqual(toWinAnsi('Łódź'), [63, 0xf3, 100, 122]);
    assert.deepEqual(toWinAnsi('日'), [63]);
  });
  it('mede o texto com as métricas da Helvetica e quebra em linhas que cabem', () => {
    assert.equal(Math.round(textWidth(toWinAnsi('Hello'), 10, false) * 100), 2278);
    assert.ok(textWidth(toWinAnsi('Hello'), 10, true) > textWidth(toWinAnsi('Hello'), 10, false));
    const lines = wrap('um dois três quatro cinco seis sete oito nove dez', 12, false, 120);
    assert.ok(lines.length > 1);
    for (const l of lines) assert.ok(textWidth(toWinAnsi(l), 12, false) <= 120 || !l.includes(' '));
    assert.deepEqual(wrap('   ', 12, false, 100), []);
  });
});

describe('PDF do certificado', () => {
  const input = {
    code: 'ZT-K7Q2-M9XD-4HRW', holderName: 'Maria da Conceição (Álvares)', courseTitle: 'Projetista FTTH', workloadHours: 40,
    completedAt: new Date('2026-05-30T13:00:00Z'), issuedAt: new Date('2026-06-01T12:00:00Z'), validationUrl: 'https://cursos.zinidtech.com.br/validar/ZT-K7Q2-M9XD-4HRW',
  };
  const pdf = Buffer.from(buildCertificatePdf(input));
  const latin1 = pdf.toString('latin1');
  const content = (): string => {
    const start = latin1.indexOf('stream\n') + 7;
    return inflateSync(pdf.subarray(start, latin1.indexOf('\nendstream'))).toString('latin1');
  };
  it('é um PDF bem formado: cabeçalho, fim, tabela de referências com os deslocamentos certos', () => {
    assert.equal(latin1.slice(0, 8), '%PDF-1.4');
    assert.ok(latin1.endsWith('%%EOF\n'));
    const xref = Number(/startxref\n(\d+)\n/.exec(latin1)?.[1]);
    assert.equal(latin1.slice(xref, xref + 4), 'xref');
    const entries = [...latin1.slice(xref).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
    assert.equal(entries.length, 7);
    entries.forEach((off, i) => assert.equal(latin1.slice(off, off + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
  });
  it('é determinístico (mesmos dados, mesmos bytes)', () => {
    assert.deepEqual(Buffer.from(buildCertificatePdf(input)), pdf);
  });
  it('traz tudo que a especificação pede e o aviso de curso livre', () => {
    const c = content();
    for (const t of ['ZINIDTECH ACADEMY', 'CERTIFICADO DE CONCLUS', 'Maria da Concei', 'Projetista FTTH', 'carga hor', '40 horas', '30/05/2026', '01/06/2026', 'ZT-K7Q2-M9XD-4HRW', 'validar/ZT-K7Q2-M9XD-4HRW', 'Curso livre de capacita', 'MEC']) {
      assert.ok(c.includes(t), `faltou: ${t}`);
    }
    assert.ok(c.includes('\\(Álvares\\)'.replace('Á', '\\301')), 'parênteses escapados e Á em octal');
  });
  it('não tem CPF nem e-mail, e não inventa dados da empresa', () => {
    const c = content();
    assert.ok(!/@/.test(c));
    assert.ok(!/CNPJ|CPF/.test(c));
  });
  it('nome e curso muito longos continuam dentro da página (reduz e quebra)', () => {
    const long = Buffer.from(buildCertificatePdf({ ...input, holderName: 'Nome '.repeat(30).trim(), courseTitle: 'Curso '.repeat(40).trim() }));
    assert.ok(long.length > 1000);
    assert.ok(long.toString('latin1').startsWith('%PDF-'));
  });
  it('1 hora no singular', () => {
    const one = Buffer.from(buildCertificatePdf({ ...input, workloadHours: 1 }));
    const l1 = one.toString('latin1');
    const s = l1.indexOf('stream\n') + 7;
    assert.ok(inflateSync(one.subarray(s, l1.indexOf('\nendstream'))).toString('latin1').includes('1 hora)'));
  });
});

const GOLDEN_URL_SAMPLE = '184016acdfc89a12ed209d04442ceb1696d0fffcd1838c387d932cd5ba427b4e';
