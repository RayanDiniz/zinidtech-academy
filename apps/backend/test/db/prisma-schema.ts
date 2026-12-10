import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { backendRoot } from './helpers.ts';

/**
 * Leitor mínimo do schema.prisma, só para conferir paridade com o banco real
 * (a CLI do Prisma não estava disponível ao escrever a Fase 4).
 */
export interface PField {
  name: string;
  column: string;
  type: string;
  optional: boolean;
  list: boolean;
  isRelation: boolean;
  relationFields: string[];
  unique: boolean;
  id: boolean;
}
export interface PModel {
  name: string;
  table: string;
  fields: PField[];
  indexes: string[][];
  uniques: string[][];
  ids: string[][];
}
export interface PEnum {
  name: string;
  pgName: string;
  values: string[];
}

const SCALARS = new Set(['String', 'Int', 'BigInt', 'Boolean', 'DateTime', 'Json', 'Decimal', 'Float', 'Bytes']);

export function parsePrismaSchema(file = join(backendRoot, 'prisma', 'schema.prisma')): { models: PModel[]; enums: PEnum[] } {
  const text = readFileSync(file, 'utf8').replace(/\/\/.*$/gm, '');
  const enumNames = new Set([...text.matchAll(/^enum\s+(\w+)\s*\{/gm)].map((m) => m[1] as string));
  const enums: PEnum[] = [];
  for (const m of text.matchAll(/^enum\s+(\w+)\s*\{([^}]*)\}/gm)) {
    const body = m[2] as string;
    const map = /@@map\("([^"]+)"\)/.exec(body);
    enums.push({
      name: m[1] as string,
      pgName: map ? (map[1] as string) : (m[1] as string),
      values: body.split('\n').map((l) => l.trim()).filter((l) => /^[A-Z_]+$/.test(l)),
    });
  }
  const models: PModel[] = [];
  for (const m of text.matchAll(/^model\s+(\w+)\s*\{\n([\s\S]*?)\n\}/gm)) {
    const body = m[2] as string;
    const fields: PField[] = [];
    const model: PModel = { name: m[1] as string, table: '', fields, indexes: [], uniques: [], ids: [] };
    const cols = (s: string): string[] => s.split(',').map((x) => x.trim().replace(/\(.*$/, ''));
    for (const raw of body.split('\n')) {
      const line = raw.trim();
      if (line === '') continue;
      const map = /^@@map\("([^"]+)"\)/.exec(line);
      if (map) { model.table = map[1] as string; continue; }
      const idx = /^@@index\(\[([^\]]*(?:\([^)]*\)[^\]]*)*)\]/.exec(line);
      if (idx) { model.indexes.push(cols(idx[1] as string)); continue; }
      const uq = /^@@unique\(\[([^\]]+)\]/.exec(line);
      if (uq) { model.uniques.push(cols(uq[1] as string)); continue; }
      const idm = /^@@id\(\[([^\]]+)\]/.exec(line);
      if (idm) { model.ids.push(cols(idm[1] as string)); continue; }
      if (line.startsWith('@@')) continue;
      const f = /^(\w+)\s+(\w+)(\[\])?(\?)?\s*(.*)$/.exec(line);
      if (!f) continue;
      const rest = f[5] as string;
      const type = f[2] as string;
      const isRelation = !SCALARS.has(type) && !enumNames.has(type);
      const col = /@map\("([^"]+)"\)/.exec(rest);
      const rel = /@relation\([^)]*fields:\s*\[([^\]]+)\]/.exec(rest);
      fields.push({
        name: f[1] as string,
        column: col ? (col[1] as string) : (f[1] as string),
        type,
        optional: f[4] === '?',
        list: f[3] === '[]',
        isRelation,
        relationFields: rel ? cols(rel[1] as string) : [],
        unique: /@unique\b/.test(rest),
        id: /@id\b/.test(rest),
      });
    }
    models.push(model);
  }
  return { models, enums };
}
