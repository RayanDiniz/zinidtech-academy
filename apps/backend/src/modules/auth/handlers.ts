import { ok } from '../../http/envelope.ts';
import type { ApiRequest, Principal, Route, RouteDoc } from '../../http/types.ts';
import { PASSWORD_MAX, PASSWORD_MIN } from '../../security/password.ts';
import { changePassword, forgotPassword, login, logout, logoutAll, refresh, register, resendVerification, resetPassword, verifyEmail, type AuthDeps, type RequestInfo } from './service.ts';

const info = (req: ApiRequest): RequestInfo => ({ ip: req.ip, userAgent: req.headers['user-agent'] ?? null });

const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra });

const GENERIC_ERRORS = [
  { status: 400, description: 'Corpo não é um objeto JSON válido' },
  { status: 415, description: 'Content-Type diferente de application/json' },
  { status: 422, description: 'Dados inválidos (detalhes por campo em meta.errors)' },
];

function body(description: string, properties: Record<string, unknown>, required: string[], example: unknown): NonNullable<RouteDoc['requestBody']> {
  return { description, schema: { type: 'object', required, properties }, example };
}

export function authRoutes(deps: AuthDeps): Route[] {
  const msg = {
    register: 'Se os dados forem válidos, enviamos um e-mail de confirmação. Verifique a sua caixa de entrada.',
    generic: 'Se o e-mail estiver cadastrado, enviaremos as instruções.',
  };
  return [
    {
      method: 'POST',
      path: '/api/v1/auth/register',
      operationId: 'authRegister',
      cors: 'frontends',
      rateLimit: 'auth',
      hasBody: true,
      doc: {
        summary: 'Cria uma conta de aluno',
        description:
          'Valida nome, e-mail, CPF (dígitos verificadores) e senha (política em `docs/API.md`), exige o aceite da política de privacidade e envia um e-mail de confirmação. ' +
          'A resposta é **a mesma** exista ou não uma conta com o e-mail/CPF (anti-enumeração); quem já tem conta recebe um aviso por e-mail. A conta só entra após confirmar o e-mail.',
        tags: ['Autenticação'],
        requestBody: body(
          'Dados do cadastro',
          {
            name: str('Nome completo', { minLength: 2, maxLength: 120 }),
            email: str('E-mail', { format: 'email' }),
            cpf: str('CPF, com ou sem pontuação'),
            password: str(`De ${PASSWORD_MIN} a ${PASSWORD_MAX} caracteres`, { format: 'password' }),
            consent: { type: 'boolean', description: 'Aceite da política de privacidade; deve ser true' },
          },
          ['name', 'email', 'cpf', 'password', 'consent'],
          { name: 'Maria Souza', email: 'maria@exemplo.com.br', cpf: '<CPF válido>', password: '<senha forte>', consent: true },
        ),
        responses: [{ status: 201, description: 'Cadastro recebido (resposta idêntica para e-mail novo ou já existente)' }, ...GENERIC_ERRORS, { status: 429, description: 'Limite de tentativas excedido' }],
      },
      handler: async (req) => {
        await register(deps, req.body, info(req));
        return { status: 201, body: ok(null, msg.register) };
      },
    },
    {
      method: 'POST',
      path: '/api/v1/auth/verify-email',
      operationId: 'authVerifyEmail',
      cors: 'frontends',
      rateLimit: 'auth',
      hasBody: true,
      doc: {
        summary: 'Confirma o e-mail com o token recebido',
        description: 'Token de uso único, com validade limitada. Ativa a conta.',
        tags: ['Autenticação'],
        requestBody: body('Token do link do e-mail', { token: str('Token recebido por e-mail') }, ['token'], { token: '<token>' }),
        responses: [{ status: 200, description: 'E-mail confirmado' }, ...GENERIC_ERRORS],
      },
      handler: async (req) => {
        await verifyEmail(deps, req.body, info(req));
        return { body: ok(null, 'E-mail confirmado. Agora você já pode entrar.') };
      },
    },
    {
      method: 'POST',
      path: '/api/v1/auth/resend-verification',
      operationId: 'authResendVerification',
      cors: 'frontends',
      rateLimit: 'auth',
      hasBody: true,
      doc: {
        summary: 'Reenvia o e-mail de confirmação',
        description: 'Resposta genérica (não revela se o e-mail existe). No máximo um envio por minuto por conta.',
        tags: ['Autenticação'],
        requestBody: body('E-mail da conta', { email: str('E-mail', { format: 'email' }) }, ['email'], { email: 'maria@exemplo.com.br' }),
        responses: [{ status: 202, description: 'Pedido recebido' }, ...GENERIC_ERRORS, { status: 429, description: 'Limite de tentativas excedido' }],
      },
      handler: async (req) => {
        await resendVerification(deps, req.body);
        return { status: 202, body: ok(null, msg.generic) };
      },
    },
    {
      method: 'POST',
      path: '/api/v1/auth/login',
      operationId: 'authLogin',
      cors: 'frontends',
      rateLimit: 'login',
      hasBody: true,
      doc: {
        summary: 'Entra com e-mail e senha',
        description:
          'Devolve um token de acesso (JWT, curta duração) e um refresh token opaco (uso único, com rotação). ' +
          'Erros de e-mail/senha são genéricos. Após falhas seguidas a conta é bloqueada por alguns minutos. Conta não confirmada responde 403 `EMAIL_NOT_VERIFIED` (só após senha correta).',
        tags: ['Autenticação'],
        requestBody: body('Credenciais', { email: str('E-mail', { format: 'email' }), password: str('Senha', { format: 'password' }) }, ['email', 'password'], { email: 'maria@exemplo.com.br', password: '<senha>' }),
        responses: [
          { status: 200, description: 'Sessão criada (accessToken, refreshToken, user)' },
          ...GENERIC_ERRORS,
          { status: 401, description: 'E-mail ou senha inválidos' },
          { status: 403, description: 'E-mail não confirmado ou conta indisponível' },
          { status: 429, description: 'Limite de tentativas excedido' },
        ],
      },
      handler: async (req) => ({ body: ok(await login(deps, req.body, info(req)), 'Login realizado com sucesso') }),
    },
    {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      operationId: 'authRefresh',
      cors: 'frontends',
      rateLimit: 'auth',
      hasBody: true,
      doc: {
        summary: 'Troca o refresh token por um novo par de tokens',
        description: 'Cada refresh token vale uma única vez. Reapresentar um token já usado encerra toda a sessão (suspeita de roubo).',
        tags: ['Autenticação'],
        requestBody: body('Refresh token atual', { refreshToken: str('Refresh token') }, ['refreshToken'], { refreshToken: '<refresh token>' }),
        responses: [{ status: 200, description: 'Novo par de tokens' }, ...GENERIC_ERRORS, { status: 401, description: 'Token inválido, expirado ou reutilizado' }, { status: 429, description: 'Limite de tentativas excedido' }],
      },
      handler: async (req) => ({ body: ok(await refresh(deps, req.body, info(req)), 'Sessão renovada') }),
    },
    {
      method: 'POST',
      path: '/api/v1/auth/logout',
      operationId: 'authLogout',
      cors: 'frontends',
      auth: {},
      doc: {
        summary: 'Encerra a sessão atual',
        description: 'Revoga a sessão do token de acesso usado; o refresh token dela deixa de funcionar e o token de acesso é recusado em seguida.',
        tags: ['Autenticação'],
        responses: [{ status: 200, description: 'Sessão encerrada' }, { status: 401, description: 'Não autenticado' }],
      },
      handler: async (req, ctx) => {
        await logout(deps, ctx.principal as Principal, info(req));
        return { body: ok(null, 'Sessão encerrada') };
      },
    },
    {
      method: 'POST',
      path: '/api/v1/auth/logout-all',
      operationId: 'authLogoutAll',
      cors: 'frontends',
      auth: {},
      doc: {
        summary: 'Encerra todas as sessões do usuário',
        tags: ['Autenticação'],
        responses: [{ status: 200, description: 'Sessões encerradas (data.sessions)' }, { status: 401, description: 'Não autenticado' }],
      },
      handler: async (req, ctx) => {
        const sessions = await logoutAll(deps, ctx.principal as Principal, info(req));
        return { body: ok({ sessions }, 'Todas as sessões foram encerradas') };
      },
    },
    {
      method: 'POST',
      path: '/api/v1/auth/forgot-password',
      operationId: 'authForgotPassword',
      cors: 'frontends',
      rateLimit: 'auth',
      hasBody: true,
      doc: {
        summary: 'Pede o e-mail de redefinição de senha',
        description: 'Resposta genérica (não revela se o e-mail existe). Link de uso único; no máximo um envio por minuto por conta.',
        tags: ['Autenticação'],
        requestBody: body('E-mail da conta', { email: str('E-mail', { format: 'email' }) }, ['email'], { email: 'maria@exemplo.com.br' }),
        responses: [{ status: 202, description: 'Pedido recebido' }, ...GENERIC_ERRORS, { status: 429, description: 'Limite de tentativas excedido' }],
      },
      handler: async (req) => {
        await forgotPassword(deps, req.body);
        return { status: 202, body: ok(null, msg.generic) };
      },
    },
    {
      method: 'POST',
      path: '/api/v1/auth/reset-password',
      operationId: 'authResetPassword',
      cors: 'frontends',
      rateLimit: 'auth',
      hasBody: true,
      doc: {
        summary: 'Define uma nova senha com o token do e-mail',
        description: 'Encerra todas as sessões abertas, desbloqueia a conta e avisa por e-mail.',
        tags: ['Autenticação'],
        requestBody: body('Token e nova senha', { token: str('Token recebido por e-mail'), password: str(`De ${PASSWORD_MIN} a ${PASSWORD_MAX} caracteres`, { format: 'password' }) }, ['token', 'password'], { token: '<token>', password: '<nova senha>' }),
        responses: [{ status: 200, description: 'Senha redefinida' }, ...GENERIC_ERRORS, { status: 429, description: 'Limite de tentativas excedido' }],
      },
      handler: async (req) => {
        await resetPassword(deps, req.body, info(req));
        return { body: ok(null, 'Senha redefinida. Entre com a nova senha.') };
      },
    },
    {
      method: 'POST',
      path: '/api/v1/auth/change-password',
      operationId: 'authChangePassword',
      cors: 'frontends',
      rateLimit: 'auth',
      auth: {},
      hasBody: true,
      doc: {
        summary: 'Altera a senha do usuário autenticado',
        description: 'Exige a senha atual. Encerra as demais sessões (a atual continua) e avisa por e-mail.',
        tags: ['Autenticação'],
        requestBody: body('Senha atual e nova', { currentPassword: str('Senha atual', { format: 'password' }), newPassword: str(`De ${PASSWORD_MIN} a ${PASSWORD_MAX} caracteres`, { format: 'password' }) }, ['currentPassword', 'newPassword'], { currentPassword: '<atual>', newPassword: '<nova>' }),
        responses: [{ status: 200, description: 'Senha alterada' }, ...GENERIC_ERRORS, { status: 401, description: 'Não autenticado' }, { status: 429, description: 'Limite de tentativas excedido' }],
      },
      handler: async (req, ctx) => {
        await changePassword(deps, ctx.principal as Principal, req.body, info(req));
        return { body: ok(null, 'Senha alterada. As outras sessões foram encerradas.') };
      },
    },
  ];
}
