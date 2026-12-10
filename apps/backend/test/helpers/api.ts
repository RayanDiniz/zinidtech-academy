import assert from 'node:assert/strict';
import type { ApiResponse } from '../../src/http/types.ts';
import { harness, type Harness } from './fakes.ts';

export const PASS = 'Cadeado-Azul-71';
export const API = '/api/v1';
export const data = (r: ApiResponse): any => r.body?.data;
export const errs = (r: ApiResponse): Record<string, string> => (r.body?.meta.errors ?? {}) as Record<string, string>;

export function req(h: Harness, method: string, path: string, body?: unknown, token?: string): Promise<ApiResponse> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  const [pathname = '', qs = ''] = path.split('?');
  return h.call(method, `${API}${pathname}`, { headers, body, query: Object.fromEntries(new URLSearchParams(qs)) });
}

export async function who(h: Harness, role: 'ADMIN' | 'STUDENT', email: string) {
  const u = h.authRepo.addUser({ name: `Pessoa ${role}`, email, role, passwordHash: `fake$${Buffer.from(PASS).toString('base64')}` });
  const r = await req(h, 'POST', '/auth/login', { email, password: PASS });
  assert.equal(r.status, 200);
  return { id: u.id, token: data(r).accessToken as string };
}

export async function setup(over: Parameters<typeof harness>[0] = {}) {
  const h = harness(over);
  const cat = h.store.seedCategory();
  const admin = await who(h, 'ADMIN', 'admin@exemplo.com.br');
  const student = await who(h, 'STUDENT', 'aluno@exemplo.com.br');
  const A = admin.token;
  const course = async (over: Record<string, unknown> = {}): Promise<{ id: string; slug: string }> => {
    const r = await req(h, 'POST', '/admin/courses', { title: 'Fundamentos de Redes', shortDescription: 'Do cabo ao roteamento.', categoryId: cat.id, workloadHours: 20, priceCents: 19900, ...over }, A);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return data(r);
  };
  const mod = async (courseId: string, title = 'Módulo 1'): Promise<string> => data(await req(h, 'POST', `/admin/courses/${courseId}/modules`, { title }, A)).id;
  const lesson = async (moduleId: string, over: Record<string, unknown> = {}): Promise<string> => {
    const r = await req(h, 'POST', `/admin/modules/${moduleId}/lessons`, { title: 'Aula', type: 'TEXT', content: 'Conteúdo da aula', durationSeconds: 600, status: 'PUBLISHED', ...over }, A);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return data(r).id;
  };
  const publish = async (id: string) => assert.equal((await req(h, 'POST', `/admin/courses/${id}/publish`, undefined, A)).status, 200);
  return { h, cat, admin, student, A, S: student.token, course, mod, lesson, publish };
}

