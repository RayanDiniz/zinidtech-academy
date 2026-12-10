import type { PrismaClient } from '@prisma/client';
import type { SupportCategory, SupportMessageRecord, SupportRepository, SupportStatus, SupportTicketRecord } from '../../ports.ts';

/**
 * Repositório do suporte ao aluno. A abertura do chamado e a gravação de mensagens são as funções
 * `support_open_ticket` e `support_add_message` da migração `20260108000000_support` (atômicas, testadas em PostgreSQL real).
 * Ainda não foi executado através do Prisma Client neste ambiente.
 */
interface TicketRow {
  id: string;
  userId: string;
  category: SupportCategory;
  subject: string;
  status: SupportStatus;
  createdAt: Date;
  updatedAt: Date;
  lastMessageAt: Date;
  closedAt: Date | null;
  user?: { name: string; email: string };
}
const toTicket = (r: TicketRow): SupportTicketRecord => ({
  id: r.id,
  userId: r.userId,
  ...(r.user ? { userName: r.user.name, userEmail: r.user.email } : {}),
  category: r.category,
  subject: r.subject,
  status: r.status,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  lastMessageAt: r.lastMessageAt,
  closedAt: r.closedAt,
});
const WITH_USER = { user: { select: { name: true, email: true } } } as const;
const isCode = (err: unknown, code: string): boolean => typeof err === 'object' && err !== null && (err as { code?: unknown }).code === code;

export function createSupportRepository(prisma: PrismaClient): SupportRepository {
  return {
    async open(d) {
      const rows = await prisma.$queryRaw<{ outcome: string; ticket_id: string | null }[]>`
        SELECT outcome, ticket_id FROM support_open_ticket(${d.userId}::uuid, ${d.category}::support_category, ${d.subject}::text, ${d.body}::text, ${d.maxOpen}::integer, ${d.now}::timestamptz)`;
      const r = rows[0];
      if (r?.outcome === 'created' && r.ticket_id) return { outcome: 'created', ticketId: r.ticket_id };
      return r?.outcome === 'too_many_open' ? { outcome: 'too_many_open' } : { outcome: 'no_user' };
    },
    async listByUser(userId, p) {
      const where = { userId };
      const [rows, total] = await Promise.all([
        prisma.supportTicket.findMany({ where, orderBy: { lastMessageAt: 'desc' }, skip: p.skip, take: p.take }),
        prisma.supportTicket.count({ where }),
      ]);
      return { items: rows.map(toTicket), total };
    },
    async list(filter, p) {
      const where = { ...(filter.status ? { status: filter.status } : {}), ...(filter.category ? { category: filter.category } : {}) };
      const [rows, total] = await Promise.all([
        prisma.supportTicket.findMany({ where, include: WITH_USER, orderBy: { lastMessageAt: 'desc' }, skip: p.skip, take: p.take }),
        prisma.supportTicket.count({ where }),
      ]);
      return { items: rows.map(toTicket), total };
    },
    async find(id) {
      const r = await prisma.supportTicket.findUnique({
        where: { id },
        include: { ...WITH_USER, messages: { orderBy: { createdAt: 'asc' }, select: { id: true, fromStaff: true, body: true, createdAt: true } } },
      });
      if (r === null) return null;
      return { ticket: toTicket(r), messages: r.messages as SupportMessageRecord[] };
    },
    async addMessage(d) {
      const rows = await prisma.$queryRaw<{ r: string }[]>`
        SELECT support_add_message(${d.ticketId}::uuid, ${d.authorUserId}::uuid, ${d.fromStaff}::boolean, ${d.body}::text, ${d.now}::timestamptz) AS r`;
      const r = rows[0]?.r;
      return r === 'ok' || r === 'closed' ? r : 'not_found';
    },
    async setStatus(id, status, now) {
      try {
        const r = await prisma.supportTicket.update({ where: { id }, data: { status, closedAt: status === 'CLOSED' ? now : null }, include: WITH_USER });
        return toTicket(r);
      } catch (err) {
        if (isCode(err, 'P2025')) return null;
        throw err;
      }
    },
    async countOpen() {
      return prisma.supportTicket.count({ where: { status: 'OPEN' } });
    },
  };
}
