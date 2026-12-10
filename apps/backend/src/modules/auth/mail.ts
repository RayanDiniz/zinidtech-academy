import type { MailMessage } from '../../ports.ts';

const FOOTER = '\n\n--\nZinidTech. Esta é uma mensagem automática; não responda a este e-mail.';

type Base = { from: string; to: string };

export function verificationMail(b: Base, name: string, link: string, hours: number): MailMessage {
  return {
    from: b.from,
    to: b.to,
    subject: 'Confirme o seu e-mail na ZinidTech Academy',
    text: `Olá, ${name}.\n\nPara ativar a sua conta, confirme o seu e-mail pelo link abaixo (válido por ${hours} h):\n\n${link}\n\nSe você não criou uma conta, ignore esta mensagem.${FOOTER}`,
  };
}

export function accountExistsMail(b: Base, name: string, resetLink: string): MailMessage {
  return {
    from: b.from,
    to: b.to,
    subject: 'Já existe uma conta com este e-mail',
    text: `Olá, ${name}.\n\nAlguém tentou criar uma conta na ZinidTech Academy com este e-mail, que já está cadastrado. Se foi você, basta entrar normalmente. Se esqueceu a senha, redefina por aqui:\n\n${resetLink}\n\nSe não foi você, ignore esta mensagem: nada foi alterado.${FOOTER}`,
  };
}

export function resetMail(b: Base, name: string, link: string, minutes: number): MailMessage {
  return {
    from: b.from,
    to: b.to,
    subject: 'Redefinição de senha da ZinidTech Academy',
    text: `Olá, ${name}.\n\nRecebemos um pedido para redefinir a sua senha. Use o link abaixo (válido por ${minutes} minutos e de uso único):\n\n${link}\n\nSe você não pediu, ignore esta mensagem: a sua senha continua a mesma.${FOOTER}`,
  };
}

export function passwordChangedMail(b: Base, name: string): MailMessage {
  return {
    from: b.from,
    to: b.to,
    subject: 'Sua senha foi alterada',
    text: `Olá, ${name}.\n\nA senha da sua conta na ZinidTech Academy acabou de ser alterada e as outras sessões foram encerradas. Se não foi você, redefina a senha imediatamente e entre em contato com o suporte.${FOOTER}`,
  };
}
