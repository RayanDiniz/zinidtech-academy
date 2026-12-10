import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { brl, dateBR, dateTimeBR, duration, hours, normalizeCode, plural, safeImage } from '../src/client/format.ts';

describe('formatação', () => {
  it('dinheiro em reais com vírgula e milhar', () => {
    assert.equal(brl(19699), 'R$ 196,99');
    assert.equal(brl(0), 'R$ 0,00');
    assert.equal(brl(5), 'R$ 0,05');
    assert.equal(brl(123456789), 'R$ 1.234.567,89');
    assert.equal(brl(100000), 'R$ 1.000,00');
  });
  it('duração', () => {
    assert.equal(duration(5400), '1 h 30 min');
    assert.equal(duration(2700), '45 min');
    assert.equal(duration(3600), '1 h');
    assert.equal(duration(20), '1 min');
    assert.equal(duration(0), '');
    assert.equal(duration(null), '');
  });
  it('plural e carga horária', () => {
    assert.equal(plural(1, 'aula', 'aulas'), '1 aula');
    assert.equal(plural(5, 'aula', 'aulas'), '5 aulas');
    assert.equal(hours(1), '1 hora');
    assert.equal(hours(40), '40 horas');
  });
  it('datas no fuso de Brasília (a virada do dia não escorrega)', () => {
    assert.equal(dateBR('2026-05-30T13:00:00Z'), '30/05/2026');
    assert.equal(dateBR('2026-06-01T02:30:00Z'), '31/05/2026');
    assert.equal(dateTimeBR('2026-06-01T15:05:00Z'), '01/06/2026 12:05');
    assert.equal(dateBR(null), '—');
    assert.equal(dateBR('lixo'), '—');
  });
  it('imagens só https', () => {
    assert.equal(safeImage('https://x.test/a.png'), 'https://x.test/a.png');
    assert.equal(safeImage('http://x.test/a.png'), null);
    assert.equal(safeImage('javascript:alert(1)'), null);
    assert.equal(safeImage('data:image/png;base64,AAA'), null);
    assert.equal(safeImage(null), null);
  });
  it('código do certificado', () => {
    assert.equal(normalizeCode('  zt-abcd-2345-wxyz '), 'ZT-ABCD-2345-WXYZ');
  });
});
