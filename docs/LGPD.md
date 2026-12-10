# LGPD na Academy: inventário de dados e pendências

**Isto não é parecer jurídico.** É um inventário técnico do que a plataforma guarda hoje, para a empresa decidir, com apoio jurídico, o que declarar e quais prazos adotar. **Nenhum texto de política de privacidade, termos ou base legal foi inventado aqui.** O que depende de decisão da empresa está marcado como **pendente**.

## Dados pessoais guardados (estado do código)

| Dado | Onde | Observação |
|---|---|---|
| Nome, e-mail, telefone (opcional) | `users` | O aluno edita só nome e telefone |
| CPF | `users.cpf_encrypted`, `users.cpf_hash` | Cifrado; só o próprio usuário vê, mascarado |
| Senha | `users` | Só o hash (Argon2) |
| Aceite da política | `users.privacy_consent_at`, `privacy_policy_version` | Data e versão; a versão fica vazia até a política existir |
| Sessões: IP e navegador | `user_sessions` | Apagadas 30 dias após vencer ou ser revogada (`maintenance.sql`) |
| Tokens de e-mail e senha | `auth_tokens` | Guardados só como hash; apagados 30 dias depois de usados ou vencidos |
| Auditoria: ator, ação, IP | `audit_logs` | Não é apagada pela manutenção (decisão de prazo **pendente**) |
| Pedidos e pagamentos | `orders`, `order_items`, `payments`, `payment_webhook_events` | Sem dados de cartão; o Mercado Pago guarda os dados do pagamento. O payload do webhook não guarda dados pessoais |
| Matrículas, progresso, provas, certificados | `enrollments`, `lesson_progress`, `exam_*`, `certificates`, `certificate_events` | Dados de uso do curso |
| Pedidos de suporte | `support_tickets`, `support_messages` | Texto livre escrito pelo aluno |

Sem rastreadores de terceiros, anúncios nem cookies de análise no site estático (conferido no código do `academy-web`; não houve auditoria do navegador em produção).

## O que existe para proteger

- CPF cifrado, senha só em hash, tokens só em hash, logs sem dados sensíveis (ver SECURITY.md).
- Consentimento com data e versão registrados no cadastro.
- Minimização: perfil quase todo imutável pelo aluno; CPF nunca em listagens.
- Limpeza periódica de sessões e tokens antigos.

## O que **não** existe ainda (dito sem rodeios)

- **Política de privacidade e termos de uso:** os textos não existem e **não serão inventados**. O cadastro grava a versão, mas ela fica vazia até a empresa publicar o texto e definir `PRIVACY_POLICY_VERSION`.
- **Exportação dos dados do titular** (acesso/portabilidade): **não há** rota nem tela. Hoje só seria possível por consulta manual ao banco, feita por quem administra.
- **Exclusão/anonimização a pedido do titular:** **não há** rota nem tela. O administrador pode marcar o usuário como `DELETED`, o que **não apaga** os dados nem os anonimiza. Há conflito a decidir: pedidos, certificados e auditoria podem ter de ser guardados por obrigação legal ou para provar a emissão do certificado.
- **Correção de e-mail ou CPF** pelo titular: não há; só pelo administrador, sem rota própria.
- **Encarregado (DPO) e canal de contato do titular:** não definidos. O suporte da plataforma (tickets) não é um canal LGPD formal.
- **Aviso de incidente de segurança:** não há procedimento escrito.

## Decisões pendentes da empresa

1. Texto da política de privacidade e dos termos, base legal para cada dado e `PRIVACY_POLICY_VERSION`.
2. Prazo de guarda de cada categoria (pedidos e notas fiscais costumam ter exigência fiscal; certificados; auditoria; tickets de suporte; contas inativas).
3. Quem é o encarregado e qual o e-mail de contato do titular.
4. Se haverá autoatendimento de exportação e exclusão, ou atendimento manual com prazo (a lei fixa prazos de resposta; confirme com o jurídico).
5. Compartilhamento com operadores: Mercado Pago (pagamento), provedor SMTP, hospedagem (confirmar se o servidor está no Brasil) e, no futuro, vídeo e armazenamento.

## Processo manual sugerido enquanto não houver tela (a validar com o jurídico)

1. Receber o pedido pelo canal oficial e **confirmar a identidade** do titular.
2. Exportação: um administrador do banco extrai os dados das tabelas acima daquele usuário (consulta feita e revisada por duas pessoas) e entrega por canal seguro. O CPF só é decifrado se o titular for o próprio solicitante.
3. Exclusão: definir, caso a caso, o que pode ser apagado e o que a lei obriga a manter; registrar a decisão. Não existe hoje comando pronto para isso: criar um, testado, é trabalho a fazer antes de prometer esse serviço ao público.
