import { randomUUID } from 'node:crypto';
import type { Pagination } from '../../src/http/pagination.ts';
import type { SupportFilter, SupportMessageRecord, SupportRepository, SupportTicketRecord } from '../../src/ports.ts';
import type { FakeAuthRepo } from './auth-fakes.ts';

/** Reproduz as regras das funções SQL `support_open_ticket` e `support_add_message` (testadas em PostgreSQL real). */
export class FakeSupport implements SupportRepository {
  tickets = new Map<string, SupportTicketRecord>();
  messages = new Map<string, (SupportMessageRecord & { authorUserId: string | null })[]>();
  private readonly users: FakeAuthRepo;
  constructor(users: FakeAuthRepo) {
    this.users = users;
  }
  private withUser(t: SupportTicketRecord): SupportTicketRecord {
    const u = this.users.users.get(t.userId);
    return u ? { ...t, userName: u.name, userEmail: u.email } : t;
  }
  async open(d: Parameters<SupportRepository['open']>[0]) {
    const u = this.users.users.get(d.userId);
    if (!u || u.status !== 'ACTIVE') return { outcome: 'no_user' as const };
    const open = [...this.tickets.values()].filter((t) => t.userId === d.userId && t.status !== 'CLOSED').length;
    if (open >= d.maxOpen) return { outcome: 'too_many_open' as const };
    const id = randomUUID();
    this.tickets.set(id, { id, userId: d.userId, category: d.category, subject: d.subject, status: 'OPEN', createdAt: d.now, updatedAt: d.now, lastMessageAt: d.now, closedAt: null });
    this.messages.set(id, [{ id: randomUUID(), fromStaff: false, body: d.body, createdAt: d.now, authorUserId: d.userId }]);
    return { outcome: 'created' as const, ticketId: id };
  }
  private page(items: SupportTicketRecord[], p: Pagination) {
    const sorted = [...items].sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
    return { items: sorted.slice(p.skip, p.skip + p.take), total: sorted.length };
  }
  async listByUser(userId: string, p: Pagination) {
    return this.page([...this.tickets.values()].filter((t) => t.userId === userId), p);
  }
  async list(filter: SupportFilter, p: Pagination) {
    const r = this.page([...this.tickets.values()].filter((t) => (!filter.status || t.status === filter.status) && (!filter.category || t.category === filter.category)), p);
    return { items: r.items.map((t) => this.withUser(t)), total: r.total };
  }
  async find(id: string) {
    const t = this.tickets.get(id);
    if (!t) return null;
    return { ticket: this.withUser(t), messages: (this.messages.get(id) ?? []).map(({ authorUserId: _a, ...m }) => m) };
  }
  async addMessage(d: Parameters<SupportRepository['addMessage']>[0]) {
    const t = this.tickets.get(d.ticketId);
    if (!t || (!d.fromStaff && t.userId !== d.authorUserId)) return 'not_found' as const;
    if (t.status === 'CLOSED') return 'closed' as const;
    this.messages.get(t.id)?.push({ id: randomUUID(), fromStaff: d.fromStaff, body: d.body, createdAt: d.now, authorUserId: d.authorUserId });
    this.tickets.set(t.id, { ...t, status: d.fromStaff ? 'ANSWERED' : 'OPEN', lastMessageAt: d.now, updatedAt: d.now });
    return 'ok' as const;
  }
  async setStatus(id: string, status: 'OPEN' | 'CLOSED', now: Date) {
    const t = this.tickets.get(id);
    if (!t) return null;
    const n = { ...t, status, closedAt: status === 'CLOSED' ? now : null, updatedAt: now };
    this.tickets.set(id, n);
    return this.withUser(n);
  }
  async countOpen() {
    return [...this.tickets.values()].filter((t) => t.status === 'OPEN').length;
  }
}
