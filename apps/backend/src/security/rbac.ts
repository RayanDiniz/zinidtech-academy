import type { Role } from '../http/types.ts';

export const ROLES: readonly Role[] = ['SUPER_ADMIN', 'ADMIN', 'INSTRUCTOR', 'STUDENT'];
export const ADMIN_ROLES: readonly Role[] = ['SUPER_ADMIN', 'ADMIN'];

const RANK: Record<Role, number> = { SUPER_ADMIN: 4, ADMIN: 3, INSTRUCTOR: 2, STUDENT: 1 };

export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

/**
 * Quem pode gerenciar a conta de quem. SUPER_ADMIN gerencia qualquer outro usuário;
 * ADMIN gerencia apenas INSTRUCTOR e STUDENT (nunca outro ADMIN nem SUPER_ADMIN);
 * os demais papéis não gerenciam ninguém. Ninguém gerencia a si mesmo por esta regra.
 */
export function canManageUser(actor: { id: string; role: Role }, target: { id: string; role: Role }): boolean {
  if (actor.id === target.id) return false;
  if (actor.role === 'SUPER_ADMIN') return true;
  if (actor.role === 'ADMIN') return RANK[target.role] < RANK.ADMIN;
  return false;
}

/** Só o SUPER_ADMIN altera papéis. */
export const canChangeRoles = (actor: Role): boolean => actor === 'SUPER_ADMIN';
