# iFood — correção de importação concorrente em 14/12/2026

## Incidente confirmado e autorização

Gabriel relatou possível duplicidade após a importação do iFood em 14/12/2026. A análise somente leitura identificou dois lotes da Adega, 5370001 e 5370002, iniciados às 12h52min58s e 12h53min10s de Brasília. Ambos selecionavam 107 pedidos de 13/12/2026. O identificador completo do iFood constava dos erros de persistência e permitiu comparar cada venda excedente à venda canônica, incluindo data, valor, empresa, filial, itens e movimentos de estoque.

Foram confirmadas 134 vendas ativas para 107 pedidos únicos: 27 cópias excedentes, R$ 921,73 a mais no faturamento e 155 unidades baixadas a mais, em 48 linhas de itens. O total correto dos pedidos únicos era R$ 4.608,23, contra R$ 5.529,96 incluindo as cópias.

Gabriel autorizou executar a correção às 19h49 de 14/12. O escopo aprovado foi cancelar somente essas 27 cópias, preservar os 107 pedidos válidos e estornar somente suas baixas duplicadas. Não foi autorizada exclusão dos lotes inteiros, reconstrução de outros períodos ou mudança de regras financeiras.

## Causa

O importador verificava se o UUID já existia, mas criava a venda, os itens e as baixas antes de inserir o vínculo `ifoodImportedOrders`. Duas solicitações sobrepostas podiam ler a ausência do mesmo UUID e produzir efeitos simultaneamente. O índice único evitava dois vínculos, mas o erro posterior não desfazia venda/estoque. Não foi comprovada a origem da segunda solicitação; não atribuir a duplo clique, nova aba ou retry automático sem evidência.

O número curto em `sales.platformOrderId` não é a identidade completa. UUIDs diferentes com mesmo número curto podem ser pedidos distintos. Este incidente não foi um erro de multiplicação de preço de combo.

## Saneamento aplicado na base compartilhada

A ferramenta `scripts/sanitize-ifood-december-2026.mjs` restringe a operação à empresa 1, filial 1 e aos 27 IDs aprovados. Revalida todas as vendas e itens, os 107 vínculos, movimentos originais e a ausência de dependências em receitas, diários/contabilização e recebíveis. Bloqueia dados alterados, empresa incorreta, vínculos imprevistos ou movimentos que não comprovem a baixa em dobro.

Antes de escrever, salvou um snapshot completo das linhas afetadas fora do repositório. Em uma transação, aplicou incrementos aditivos de estoque, criou 48 movimentos `ESTORNO`, cancelou 27 vendas com justificativa contendo UUID e venda preservada, registrou 27 auditorias individuais e um recibo de lote. Usou locks e marcou o lote para impedir uma segunda aplicação. Nenhuma venda, item, vínculo ou movimento original foi excluído.

Resultado confirmado por verificador independente somente leitura em 14/12 às 19h56:

| Controle                           |   Resultado |
| ---------------------------------- | ----------: |
| Pedidos canônicos preservados      |         107 |
| Receita desses pedidos ativos      | R$ 4.608,23 |
| Cópias canceladas                  |          27 |
| Excesso removido da receita ativa  |   R$ 921,73 |
| Movimentos novos de estorno        |          48 |
| Unidades devolvidas ao estoque     |         155 |
| Produtos com incremento de estoque |          34 |
| Registros de auditoria             |          28 |

As 107 vendas canônicas foram comparadas integralmente ao snapshot e permaneceram iguais. Todos os itens das 134 vendas, os vínculos canônicos, os movimentos originais e os dois logs de importação permaneceram iguais. Os logs `PARTIAL` são evidência original do incidente e não foram reescritos como sucesso. O saneamento está documentado separadamente na auditoria.

Estornos foram datados no momento da correção; não se reescreveu o histórico de movimentos de 13/12. O saldo dos produtos foi incrementado pela quantidade excedente, não redefinido por um saldo antigo, preservando movimentações legítimas posteriores. Nenhuma escrita da ferramenta atingiu A Brasa.

Evidências operacionais privadas ficam em `/home/ubuntu/outputs/saneamento-ifood-2026-12-14/`, incluindo snapshot anterior, resultado e verificação independente; não são assets públicos nem conteúdo do repositório. O verificador `scripts/verify-ifood-december-2026.mjs` executa apenas SELECT e não reaplica estorno.

## Proteção futura de código

O backend reserva o UUID completo com INSERT normal no índice único antes de criar venda/estoque. Reserva, venda, itens, movimentos, atualização de estoque e conclusão do vínculo ficam na mesma transação por pedido. Qualquer falha reverte o pedido; concorrência e reenvio da mesma identidade já confirmada não criam novos efeitos. O vínculo recebe data e valor. O marco anual é observado somente depois do commit.

Empresa de produtos, preços e mapeamentos é verificada. Mapeamentos legados com `companyId` nulo são aceitos somente quando o produto vinculado comprova a empresa ativa: 45 registros reais desse tipo foram encontrados e preservados, sem backfill. UUID de outra empresa não pode ser apropriado nem considerado uma duplicata local silenciosamente.

A tela usa guarda síncrona antes do primeiro await para impedir reentrada no mesmo componente, além do estado de processamento. Não promete coordenação entre abas; a garantia definitiva é transacional. Falhas parciais não recebem sucesso total nem apagam arquivos/seleção. Histórico distingue status, totais e registros não importados, com mensagens legíveis sem exibir SQL.

A exclusão de lotes parciais/com erro é bloqueada para evitar remoção de pedidos válidos. Permanece fora deste escopo redesenhar o mecanismo legado de exclusão de lotes completos ou recuperar arbitrariamente pedidos de outros períodos.

O retorno novo separa `importedCount`, `alreadyImportedCount` e `failedCount`; `success` só é verdadeiro sem falhas. Nos logs novos, `skippedOrders` conta apenas pedidos já existentes; falhas permanecem no status e em `errorMessage`. Os logs históricos do incidente conservam a semântica antiga e os valores originais, por isso a interface não interpreta automaticamente todo registro não importado legado como duplicata.

## Validação e entrega

O saneamento foi ensaiado em MySQL 8 descartável, restrito a loopback. Cinco regressões validam dry-run sem escrita, cancelamento/estorno exatos, idempotência, rollback completo após falha, dependências financeiras e falha de snapshot. Uma fixture fictícia determinística no repositório permite repetir os testes sem dados financeiros privados.

Foram aprovados 14 testes backend com router/helper reais em MySQL 8 isolado, repetidos em mais três rodadas. Cobrem duas solicitações concorrentes e oito transações disputando o mesmo UUID, reimportação inteira, repetição dentro da solicitação, rollback após baixas/divergências provocado por erro real no UPDATE final, códigos curtos iguais com UUIDs distintos, UUID/produto de outra empresa, mapeamentos legados comprovados, resultado parcial e consultas empresariais. A suíte exige variável de isolamento e URL loopback; sem essa guarda, não conecta e é ignorada. A ferramenta TiDB padrão não pôde iniciar por ausência do binário, portanto não se afirma validação do cenário concorrente no TiDB remoto.

Os 31 testes frontend exercitam os handlers reais com harness de hooks e APIs externas simuladas. Não verificam DOM, eventos/scheduler do React nem navegador operacional. Os 10 testes existentes de normalização de preços também passaram. Com as cinco regressões do saneamento, são 60 casos focados distintos, sem contabilizar as rodadas repetidas.

O build de produção passou. Permanecem 52 diagnósticos TypeScript legados, nos mesmos locais/códigos; nenhuma alteração financeira/contábil geral foi feita para tentar removê-los.

Na conferência da migração, o projeto não tinha Dockerfile nem declaração de publicação do servidor. Foi acrescentado empacotamento com Node 22, pnpm 10.4.1, lockfile existente e o mesmo `pnpm build`/`node dist/index.js`. O contrato de readiness reutiliza `/api/health/backup-protocol`, sem mudar APIs de login ou dados. A marca de projeto referencia o logo ABRWF original já versionado.

Somente placeholders de uma lista explícita de configuração pública são compilados e preenchidos no início do container; credenciais de banco/API/JWT não integram essa lista. O fluxo de login existente não foi reescrito. Três testes verificam a lista pública, escape de HTML/JavaScript e configuração ausente. O build com esses mesmos placeholders passou e o preenchimento não deixou tokens residuais. Somados aos 60 testes de lógica, são 63 casos focados distintos. O build/container hospedado e o login operacional após publicar não foram executados nesta entrega; publicação permanece com Gabriel.

O saneamento já vale na base operacional, independente de publicação. A proteção de código é uma nova versão e precisa ser publicada para substituir o importador atualmente em produção. Não é necessário reimportar o lote corrigido. Login/PIN/corte às 04h, Metas, Consumo, aviso anual, backup e stash de Promoções/KDS permanecem preservados.
