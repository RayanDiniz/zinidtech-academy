# Pendências antes de publicar a Política de Privacidade

Texto em [POLITICA-PRIVACIDADE.md](POLITICA-PRIVACIDADE.md) (versão 1.0, 11/12/2026). Está no repositório como texto-fonte; **nada foi publicado** no site e a plataforma ainda não exibe nem versiona essa política. Estas pendências não são revisão jurídica: um advogado deve olhar o texto antes da publicação.

## A. Fora do código (com a empresa)

1. **Termos de Uso:** a política linka `https://cursos.zinidtech.com.br/termos-de-uso`, página que não existe. Escrever os Termos (compra, prazo de acesso, reembolso e arrependimento de 7 dias do CDC, uso do conteúdo, certificados) ou tirar o link.
2. **E-mail `privacidade@zinidtech.com.br`:** criar e testar a caixa, e definir quem responde e como cumprir os 15 dias.
3. **Revisão jurídica** do texto, incluindo a frase de dispensa do encarregado (Res. CD/ANPD nº 2/2022; não vale para tratamento de alto risco).
4. **Contador:** confirmar os 5 anos para pedidos e dados de pagamento.
5. **Transferência internacional (seção 5):** o texto é condicional ("caso... fora do Brasil"). Confirmar no contrato da HostGator onde ficam os servidores e o que o suporte acessa, e ajustar o texto para a realidade (e citar o mecanismo realmente usado).
6. **HostGator para e-mail transacional:** a política diz isso. Conferir se será mesmo o SMTP usado (a plataforma exige SMTP em produção).

## B. A política afirma, o sistema ainda não faz

| Texto da política | Situação hoje |
| :-- | :-- |
| Seção 10: menores de 18 só com consentimento dos pais | **Não existe** fluxo: o cadastro não coleta idade nem autorização dos responsáveis. Ou se cria o fluxo, ou se volta ao texto "somente maiores de 18" (com declaração de maioridade no cadastro). |
| Seção 6: registros de acesso 6 meses | Hoje sessões são apagadas 30 dias após expirar (`maintenance.sql`). Auditoria guarda IP, mas não necessariamente todo acesso. Conferir se cobre o Marco Civil art. 15 e ajustar. |
| Seção 6: auditoria 1 ano | Não há rotina que apague auditoria; hoje fica indefinidamente. Criar limpeza ou ajustar o prazo. |
| Seção 6: pedidos de suporte 2 anos; progresso/notas 5 anos após encerrar conta; contas sem uso 2 anos com aviso em 1 ano | **Nenhuma rotina automática** implementa isso. Hoje seria manual. |
| Seção 6: pedidos 5 anos | Sem rotina de eliminação; apenas guarda. |
| Seção 7: exportação e exclusão por pedido | Manual, como o texto diz. Funções de exportar/excluir na plataforma não existem. |
| Seção 8: HTTPS e backups cifrados | Dependem do servidor configurado como em `DEPLOYMENT.md`. A cifra do backup só ocorre se `GPG_RECIPIENT` estiver definido no `backup.sh` (opcional). Só afirmar quando estiver ativo. |
| Seção 5: "único instrutor" | Verdadeiro hoje; se houver outros instrutores, atualizar. |
| Seção 12: "registra a versão que você aceitou" | O cadastro só grava versão se `PRIVACY_POLICY_VERSION` estiver definida (hoje vazia); definir como `1.0`. |

## C. Para publicar no site (precisa de autorização)

- Definir `PRIVACY_POLICY_VERSION=1.0` na configuração.
- Criar a página da política no academy-web e linkar no cadastro e no rodapé.
- Decidir a seção 10 (menores) e ajustar o cadastro conforme a decisão.
- Decidir se ajusto a limpeza de dados (sessões 6 meses, auditoria 1 ano) para bater com a tabela da seção 6.
