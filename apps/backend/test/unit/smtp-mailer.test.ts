import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { createSmtpMailer } from '../../src/infra/mail/smtp-mailer.ts';

// Servidor SMTP mínimo (sem TLS, sem autenticação): aceita uma mensagem e guarda o que recebeu.
function fakeSmtp(): { server: Server; received: string[] } {
  const received: string[] = [];
  const server = createServer((socket) => {
    let inData = false;
    let data = '';
    let buf = '';
    socket.write('220 fake ESMTP\r\n');
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) { data += buf; buf = ''; return; }
          data += buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          received.push(data);
          data = '';
          socket.write('250 OK queued\r\n');
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') socket.write('250 fake\r\n');
        else if (cmd === 'DATA') { inData = true; socket.write('354 go\r\n'); }
        else if (cmd === 'QUIT') { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('250 OK\r\n');
      }
    });
  });
  return { server, received };
}

describe('SMTP mailer (nodemailer real contra um servidor SMTP falso)', () => {
  const fake = fakeSmtp();
  let port = 0;
  before(async () => {
    await new Promise<void>((r) => fake.server.listen(0, '127.0.0.1', () => r()));
    port = (fake.server.address() as AddressInfo).port;
  });
  after(() => new Promise<void>((r) => fake.server.close(() => r())));

  it('entrega a mensagem com remetente, destinatário, assunto e texto', async () => {
    const mailer = createSmtpMailer({ host: '127.0.0.1', port, secure: false });
    await mailer.send({ from: 'Academy <nao-responda@exemplo.com>', to: 'aluno@exemplo.com', subject: 'Confirme seu e-mail', text: 'Olá, aluno.' });
    assert.equal(fake.received.length, 1);
    const raw = fake.received[0] as string;
    assert.match(raw, /^From: .*nao-responda@exemplo\.com/m);
    assert.match(raw, /^To: aluno@exemplo\.com/m);
    assert.match(raw, /^Subject: Confirme seu e-mail/m);
    assert.match(raw, /Ol=C3=A1, aluno\./); // texto em UTF-8, codificado em quoted-printable
  });

  it('falha de forma visível quando o servidor não responde', async () => {
    const mailer = createSmtpMailer({ host: '127.0.0.1', port: 1, secure: false });
    await assert.rejects(() => mailer.send({ from: 'a@exemplo.com', to: 'b@exemplo.com', subject: 's', text: 't' }));
  });
});
