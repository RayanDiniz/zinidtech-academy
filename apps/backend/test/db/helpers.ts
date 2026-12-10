import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Apoio aos testes de banco. Usa o cliente `psql` (sem driver Node) contra um PostgreSQL real.
 * Configure com as variáveis padrão PGHOST, PGPORT e PGUSER (e PGPASSWORD, se precisar).
 * Cada arquivo de teste cria um banco temporário, aplica TODAS as migrações em ordem e o remove ao final.
 */
export const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const migrationsDir = join(backendRoot, 'prisma', 'migrations');

export interface SqlResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function psql(db: string, args: string[], input?: string): SqlResult {
  const r = spawnSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', db, ...args], {
    input,
    encoding: 'utf8',
  });
  return { ok: r.status === 0, stdout: r.stdout ?? '', stderr: (r.stderr ?? '') + (r.error ? String(r.error) : '') };
}

/** Há um PostgreSQL acessível com as variáveis PG* atuais? */
export function postgresAvailable(): boolean {
  return psql('postgres', ['-Atc', 'select 1']).stdout.trim() === '1';
}

export function migrationFiles(): string[] {
  return readdirSync(migrationsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .map((name) => join(migrationsDir, name, 'migration.sql'));
}

export interface TestDb {
  name: string;
  /** Executa SQL; nunca lança. */
  run(sql: string): SqlResult;
  /** Executa SQL em outra conexão, sem bloquear (para testes de concorrência). */
  runAsync(sql: string): Promise<SqlResult>;
  /** Executa SQL que deve funcionar e devolve a primeira linha da saída. */
  scalar(sql: string): string;
  /** Executa SQL que deve funcionar e devolve as linhas (colunas separadas por "|"). */
  rows(sql: string): string[][];
  drop(): void;
}

export function createTestDb(): TestDb {
  const name = `zt_test_${randomBytes(5).toString('hex')}`;
  const created = psql('postgres', ['-c', `create database ${name}`]);
  if (!created.ok) throw new Error(`Não foi possível criar o banco de teste: ${created.stderr}`);
  for (const file of migrationFiles()) {
    const applied = psql(name, ['-f', file]);
    if (!applied.ok) {
      psql('postgres', ['-c', `drop database if exists ${name} with (force)`]);
      throw new Error(`Falha ao aplicar ${file}: ${applied.stderr}`);
    }
  }
  const run = (sql: string): SqlResult => psql(name, ['-At'], sql);
  const runAsync = (sql: string): Promise<SqlResult> =>
    new Promise((resolveP) => {
      const child = spawn('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', name]);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('close', (code) => resolveP({ ok: code === 0, stdout, stderr }));
      child.stdin.end(sql);
    });
  return {
    name,
    run,
    runAsync,
    scalar(sql) {
      const r = run(sql);
      if (!r.ok) throw new Error(`SQL falhou: ${r.stderr}\n${sql}`);
      return r.stdout.split('\n')[0] ?? '';
    },
    rows(sql) {
      const r = run(sql);
      if (!r.ok) throw new Error(`SQL falhou: ${r.stderr}\n${sql}`);
      return r.stdout
        .split('\n')
        .filter((l) => l !== '')
        .map((l) => l.split('|'));
    },
    drop() {
      psql('postgres', ['-c', `drop database if exists ${name} with (force)`]);
    },
  };
}

/** Texto do SQL de uma migração (para testes de conteúdo). */
export function readMigrations(): string {
  return migrationFiles().map((f) => readFileSync(f, 'utf8')).join('\n');
}
