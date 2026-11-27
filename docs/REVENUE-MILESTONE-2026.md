# Aviso de R$ 1 milhão — ABRWF / 2026

## Escopo

Notificação discreta dentro do ABRWF quando o faturamento combinado da **Adega Beira Rio (empresa 1)** e da **A Brasa (empresa 2)** atingir ou superar **R$ 1.000.000,00 no ano de 2026**. Não há card, indicador ou nova seção no Dashboard, confete, animação comemorativa, envio pelo Manus, e-mail ou push externo.

A checagem ocorre a cada 30 segundos enquanto uma sessão de gestão autorizada está ativa e a aba está visível, também ao recuperar foco/conexão. Não prolonga a sessão nem substitui atividade humana. Com o ERP fechado, bloqueado por PIN ou sem gestão autorizada conectada, não há monitor externo: a checagem acontece no próximo acesso elegível. O instante registrado é o da primeira consulta que observou o alcance, não a hora exata da venda que cruzou o limite.

## Base de cálculo

Somente vendas `ACTIVE`, somadas por `sales.finalAmount`, e implantações/ajustes `APPROVED` de `historicalRevenueAdjustments.amount`. Cada fonte e empresa é agregada separadamente e somada em centavos inteiros (`BigInt`), sem multiplicar itens ou usar ponto flutuante.

O ano é civil no fuso `America/Sao_Paulo`: vendas desde `2026-01-01 03:00:00` UTC até antes de `2027-01-01 03:00:00` UTC, limitadas ao instante observado. Ajustes usam a data de negócio de 2026 até o dia corrente de São Paulo. Vendas canceladas, rascunhos, anos anteriores, datas futuras, outras receitas e Consumo não contam.

## Permissões e PIN

Cada operação utiliza `protectedProcedure`, preservando identidade, bloqueio, sessão individual e corte diário às 04h. O servidor exige administrador não bloqueado e vínculos administrativos reais nas duas empresas ativas, cobrindo todas as filiais ativas de cada uma. Não confia em empresa, usuário ou valor enviado pelo navegador. Não utiliza `productionReadProcedure`, não amplia acesso KDS e não exibe consolidado em páginas públicas ou terminais de produção.

## Notificação única e confirmação

O alcance do marco é registrado uma única vez por atualização condicional `ARMED → REACHED`, com snapshot durável. Uma queda posterior do faturamento por cancelamento não rearma o aviso.

A confirmação é **individual por administrador elegível**. Cada um recebe uma notificação e clica em **Entendido**; após confirmação no servidor, o aviso não volta em novas navegações, logins, dispositivos ou abas daquele usuário. Confirmar para um administrador não apaga o aviso de outro.

Uma posse temporária de 120 segundos, renovada pela checagem, impede que duas abas/dispositivos apresentem simultaneamente o aviso ao mesmo usuário. A interface oculta o aviso em aba invisível, no bloqueio, ao perder permissão ou ao expirar a posse. Se a aba fechar ou o usuário sair sem clicar em Entendido, a notificação permanece pendente e poderá reaparecer após expirar a posse. Isso evita considerar uma resposta de rede como prova de leitura.

Não existe garantia de entrega visual exatamente uma vez em falhas arbitrárias de navegador/rede: o compromisso é um registro de marco, uma confirmação idempotente por usuário e uma posse ativa por vez. Falha na confirmação é informada; não se registra leitura fictícia.

A detecção só é executada em 2026. Um marco já registrado continua disponível para confirmação após a virada do ano, sem somar faturamento de 2027. Se não houve consulta elegível em 2026, não se inventa alcance retroativo.

## Migração e dados

Migração `drizzle/0014_annual_revenue_milestone.sql` apenas adiciona `annualRevenueMilestones` e `annualRevenueMilestoneReceipts`, mais a configuração real `ARMED` do marco. O gerador foi executado em escopo restrito porque o snapshot legado propunha alterações em `expenses`, canceladas e não aplicadas. Defaults de timestamps foram normalizados para `CURRENT_TIMESTAMP(3)` por compatibilidade MySQL/TiDB.

Nenhuma venda, estoque, meta, ajuste histórico, autorização, PIN ou automação existente é modificada. Os rascunhos de Promoções/KDS permanecem separados no stash de 25/11/2026.

## Consulta real de referência

Consulta somente leitura em 27/11/2026 às 07h31 de Brasília, executando o SQL real do motor sem chamar `poll` ou `ack`:

| Empresa | Vendas válidas | Implantações aprovadas | Total de 2026 |
|---|---:|---:|---:|
| Adega Beira Rio | R$ 931.806,90 | R$ 17.770,25 | R$ 949.577,15 |
| A Brasa | R$ 47.126,90 | R$ 1.476,93 | R$ 48.603,83 |
| Consolidado | R$ 978.933,80 | R$ 19.247,18 | **R$ 998.180,98** |

Faltavam **R$ 1.819,02**. Esses valores são um retrato daquela consulta, não uma promessa de valor atual na publicação. O cálculo da aplicação consulta novamente o banco. O controle real continuava `ARMED`, sem snapshot de alcance e com zero recibos; nenhum aviso real foi disparado ou confirmado. Gabriel Morais e Ricardo Pereira foram os administradores elegíveis na conferência dos vínculos atuais.

## Entrega

Implementação concluída e pronta para checkpoint/publicação. A ativação na versão operacional depende de publicar o projeto. **629 testes focados aprovados em 23 arquivos**, incluindo limites exatos, ano/fuso, cancelados, ajustes, concorrência, posse/renovação/expiração, confirmação idempotente e permissões. Build de produção aprovado. Permanecem os 52 diagnósticos TypeScript preexistentes, sem novo diagnóstico nesta entrega.

QA de navegador com todas as APIs fictícias confirmou zero consulta do marco antes do gate ativo, notificação após desbloqueio, montagem estável em navegação, ocultação no bloqueio, uma confirmação e ausência de repetição após novo desbloqueio. Capturas desktop 1440×900 e celular 390×844 conferidas. A concorrência SQL entre abas foi validada em adaptador de banco em memória; não foi simulada com recibos reais. A montagem/estado de impressão KDS foi coberta pela regressão da barreira, sem impressão física.

Os arquivos temporários de QA foram removidos do projeto antes do build final. O teste não criou vendas fictícias, não forçou `REACHED` nem confirmou o marco real. Primeiro alcance e confirmação operacionais continuam pendentes de uso real após publicação.
