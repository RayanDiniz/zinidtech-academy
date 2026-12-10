import type { MailMessage } from '../../ports.ts';
import { CATEGORY_LABEL, type CATEGORIES } from './schema.ts';

/**
 * Aviso para a equipe. Texto puro, assunto fixo e sem Reply-To: a resposta é dada pelo painel,
 * então o e-mail do aluno não precisa sair do sistema. Não leva o texto da mensagem, só o aviso e o assunto escolhido.
 */
export function composeSupportMail(t: { category: (typeof CATEGORIES)[number]; subject: string; id: string }, opts: { from: string; to: string; adminUrl: string }): MailMessage {
  const lines = [
    'Novo pedido de suporte na ZinidTech Academy.',
    '',
    `Assunto: ${CATEGORY_LABEL[t.category]}`,
    `Título: ${t.subject.replace(/[\r\n]+/g, ' ')}`,
    '',
    `Responder no painel: ${opts.adminUrl}/admin/suporte/${t.id}`,
  ];
  return { from: opts.from, to: opts.to, subject: 'Novo pedido de suporte (Academy)', text: lines.join('\n') };
}
