import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, html, raw } from '../src/client/html.ts';

describe('template de HTML', () => {
  it('escapa tudo que é interpolado', () => {
    const evil = '<img src=x onerror=alert(1)>"\'&';
    assert.equal(html`<p>${evil}</p>`.value, '<p>&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;</p>');
  });
  it('aceita html aninhado, listas, nulos e falsos', () => {
    const inner = html`<b>${'<x>'}</b>`;
    assert.equal(html`${inner}${[inner, 'a<']}${null}${undefined}${false}${0}`.value, '<b>&lt;x&gt;</b><b>&lt;x&gt;</b>a&lt;0');
  });
  it('raw só vale para o que o código marca', () => {
    assert.equal(html`${raw('<i>')}`.value, '<i>');
    assert.equal(html`${'<i>'}`.value, '&lt;i&gt;');
    assert.equal(escapeHtml(5), '5');
  });
  it('um objeto parecido não vira html seguro', () => {
    assert.equal(html`${{ value: '<b>' }}`.value, '[object Object]');
  });
});
