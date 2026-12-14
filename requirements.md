# Requisitos do ABRWF — registro de continuidade

Este registro complementa o histórico existente em `todo.md` e na documentação do projeto. Não substitui funcionalidades aprovadas nem reabre pendências históricas resolvidas.

## Integridade operacional

Preservar a identidade do ERP, os dados e o isolamento entre Adega Beira Rio e A Brasa. Não alterar regras de autenticação, PIN, corte diário às 04h, montagem do KDS, canais/plataformas Delivery, Consumo, Metas ou aviso administrativo do marco anual por causa desta correção. Rascunhos de Promoções/KDS permanecem no stash de 25/11/2026.

## Correção iFood autorizada em 14/12/2026

Gabriel autorizou corrigir as 27 vendas excedentes comprovadas na importação concorrente da Adega, nos lotes 5370001 e 5370002. Manter os 107 pedidos válidos, suas vendas, seus itens e os vínculos completos do iFood. Cancelar somente as 27 cópias identificadas por UUID nos erros dos lotes e comparação de itens; preservar os registros para auditoria. Estornar somente as 155 unidades baixadas a mais, sem redefinir saldo de produtos e sem excluir movimentos originais. O excesso de faturamento confirmado é R$ 921,73.

O saneamento deve revalidar dados atuais, impedir aplicação repetida, bloquear dependências financeiras/contábeis não tratadas, salvar evidência anterior e executar cancelamento, estorno e auditoria em uma transação. Nenhum pedido da A Brasa ou lançamento fora dos IDs aprovados será corrigido por esta operação.

## Importação futura

Um UUID de pedido iFood pode produzir no máximo uma venda, seus itens e suas baixas de estoque. Reservar a identidade única antes de produzir efeitos, em uma transação por pedido; qualquer falha reverte todos os efeitos daquele pedido. Execuções simultâneas e reenvios de pedidos existentes não podem duplicar faturamento ou estoque. Números curtos iguais com UUIDs diferentes não constituem duplicidade automaticamente.

Validar empresa dos produtos e vínculos. Não apropriar pedido previamente vinculado a outra empresa. Manter normalização de preços unitários/combos e total oficial já aprovada. Detecção do marco de faturamento permanece posterior ao commit.

A tela deve impedir reentrada imediata durante uma importação e apresentar sucesso, pedidos já existentes e falhas honestamente. Falhas parciais não podem receber mensagem de sucesso total nem apagar arquivos necessários à análise. Não afirmar que a trava da tela coordena abas ou máquinas; a garantia definitiva pertence ao banco e à transação.

## Entrega

O saneamento autorizado é aplicado à base compartilhada após validação. A correção de código é validada em banco isolado, salva como versão e fica disponível para publicação, sem publicar automaticamente.
