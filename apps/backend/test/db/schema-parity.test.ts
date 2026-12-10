import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, postgresAvailable, type TestDb } from './helpers.ts';
import { parsePrismaSchema } from './prisma-schema.ts';

const skip = postgresAvailable() ? false : 'PostgreSQL indisponível; paridade schema.prisma x banco não verificada';

interface DbColumn { table: string; column: string; nullable: boolean }

describe('paridade entre schema.prisma e o banco migrado', { skip }, () => {
  let db: TestDb;
  const { models, enums } = parsePrismaSchema();
  let columns: DbColumn[] = [];
  let indexes: { table: string; cols: string[]; unique: boolean; partial: boolean }[] = [];
  let fks: { table: string; cols: string[] }[] = [];
  let pgEnums: Record<string, string[]> = {};

  before(() => {
    db = createTestDb();
    columns = JSON.parse(db.scalar(`select coalesce(json_agg(json_build_object('table', table_name, 'column', column_name, 'nullable', is_nullable = 'YES')), '[]') from information_schema.columns where table_schema='public'`));
    indexes = JSON.parse(db.scalar(`
      select coalesce(json_agg(json_build_object('table', t.relname, 'cols', (select json_agg(a.attname order by k.ord) from unnest(i.indkey) with ordinality k(attnum, ord) join pg_attribute a on a.attrelid = t.oid and a.attnum = k.attnum), 'unique', i.indisunique, 'partial', i.indpred is not null)), '[]')
      from pg_index i join pg_class t on t.oid = i.indrelid where t.relnamespace = 'public'::regnamespace`));
    fks = JSON.parse(db.scalar(`
      select coalesce(json_agg(json_build_object('table', t.relname, 'cols', (select json_agg(a.attname order by k.ord) from unnest(c.conkey) with ordinality k(attnum, ord) join pg_attribute a on a.attrelid = t.oid and a.attnum = k.attnum))), '[]')
      from pg_constraint c join pg_class t on t.oid = c.conrelid where c.contype = 'f' and c.connamespace = 'public'::regnamespace`));
    pgEnums = {};
    for (const [name, label] of db.rows(`select t.typname, e.enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid order by t.typname, e.enumsortorder`)) {
      (pgEnums[name as string] ??= []).push(label as string);
    }
  });
  after(() => db?.drop());

  const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
  const colOf = (model: (typeof models)[number], field: string): string => {
    const f = model.fields.find((x) => x.name === field);
    assert.ok(f, `campo ${model.name}.${field} não existe`);
    return f.column;
  };

  it('o schema tem uma model por tabela do banco, e vice-versa', () => {
    const dbTables = [...new Set(columns.map((c) => c.table))].sort();
    assert.deepEqual(models.map((m) => m.table).sort(), dbTables);
    assert.ok(models.every((m) => m.table !== ''), 'toda model precisa de @@map');
  });

  it('colunas e nulabilidade coincidem em todas as tabelas', () => {
    for (const m of models) {
      const scalar = m.fields.filter((f) => !f.isRelation);
      const dbCols = columns.filter((c) => c.table === m.table);
      assert.deepEqual(scalar.map((f) => f.column).sort(), dbCols.map((c) => c.column).sort(), `colunas de ${m.table}`);
      for (const f of scalar) {
        const c = dbCols.find((x) => x.column === f.column);
        const pk = f.id || m.ids.some((ids) => ids.includes(f.name));
        assert.equal(c?.nullable, pk ? false : f.optional, `nulabilidade de ${m.table}.${f.column}`);
      }
    }
  });

  it('enums coincidem em nome e valores (e na ordem)', () => {
    assert.deepEqual(enums.map((e) => e.pgName).sort(), Object.keys(pgEnums).sort());
    for (const e of enums) assert.deepEqual(e.values, pgEnums[e.pgName], `enum ${e.pgName}`);
  });

  it('cada @@index, @@unique e @unique do schema existe no banco', () => {
    for (const m of models) {
      const dbIdx = indexes.filter((i) => i.table === m.table);
      const wanted: { cols: string[]; unique: boolean }[] = [
        ...m.indexes.map((c) => ({ cols: c.map((x) => colOf(m, x)), unique: false })),
        ...m.uniques.map((c) => ({ cols: c.map((x) => colOf(m, x)), unique: true })),
        ...m.fields.filter((f) => f.unique).map((f) => ({ cols: [f.column], unique: true })),
      ];
      for (const w of wanted) {
        const found = dbIdx.some((i) => !i.partial && i.unique === w.unique && same(i.cols, w.cols));
        assert.ok(found, `${m.table}: índice ${w.unique ? 'único ' : ''}(${w.cols.join(', ')}) existe no schema.prisma mas não no banco`);
      }
    }
  });

  it('cada relação com `fields:` corresponde a uma chave estrangeira real', () => {
    for (const m of models) {
      for (const f of m.fields.filter((x) => x.relationFields.length > 0)) {
        const cols = f.relationFields.map((x) => colOf(m, x));
        const found = fks.some((k) => k.table === m.table && same(k.cols, cols));
        assert.ok(found, `${m.table}: relação ${f.name} (${cols.join(', ')}) sem FK no banco`);
      }
    }
  });

  it('cada chave estrangeira do banco aparece como relação no schema (exceto as deliberadamente omitidas)', () => {
    const omitted = new Set<string>([]);
    for (const k of fks) {
      const m = models.find((x) => x.table === k.table);
      assert.ok(m);
      const found = m.fields.some((f) => f.relationFields.length > 0 && same(f.relationFields.map((x) => colOf(m, x)), k.cols));
      // FKs compostas auxiliares (integridade extra) existem só no SQL
      const auxiliary = k.cols.length > 1 && ['certificates', 'exam_answers'].includes(k.table) && !m.fields.some((f) => f.relationFields.length > 1);
      assert.ok(found || auxiliary || omitted.has(`${k.table}.${k.cols.join(',')}`), `FK ${k.table}(${k.cols.join(', ')}) está no banco mas não no schema.prisma`);
    }
  });
});
