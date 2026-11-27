# Aviso de R$ 1 milhão — ABRWF / 2026

## Escopo

Notificação discreta no ABRWF quando o faturamento combinado da **Adega Beira Rio (empresa 1)** e da **A Brasa (empresa 2)** atingir ou superar **R$ 1.000.000,00 em 2026**. Mantém o visual estático aprovado, sem card ou nova seção no Dashboard, confete ou animação comemorativa. O aviso agora destaca a venda/pedido apurada no cruzamento do acumulado, a empresa, o canal/plataforma armazenada, o valor, a data da venda e os totais imediatamente antes e depois dela.

Personalização de 27/11: logo original ABRWF, cabeçalho azul-petróleo/verde estático, detalhe dourado e fundo creme; acumulado em destaque, venda/pedido em painel próprio e botão **Entendido** na largura do aviso. Layout conferido em desktop 1440×900 e celular 390×844. Não altera a campanha de aniversário, o Dashboard ou as transições do ERP.

**O registro não depende de Gabriel ou outro administrador estar conectado.** Após concluir um lançamento regular (incluindo Delivery manual e A prazo), fechar uma comanda do Salão, concluir um pedido do importador iFood ou aprovar uma implantação de faturamento, o servidor consulta o marco e guarda seu primeiro snapshot. A checagem nativa é acionada pela operação, não por timer, processo do sandbox, impressão ou cron. A venda não é invalidada se o recurso opcional do aviso falhar.

O aviso pendente é apresentado quando o administrador elegível entrar e desbloquear o ERP. Enquanto a sessão está ACTIVE e a aba visível, consulta a cada 30 segundos e ao recuperar foco/conexão. Essa consulta também pode recuperar uma detecção que falhou. Não prolonga a sessão, não substitui atividade humana e não expõe o financeiro ao KDS ou a usuários operacionais.

**Não existe envio externo nesta versão.** A opção ABRWF + Manus no celular foi apresentada, mas não houve escolha explícita do destino. Nenhum `notifyOwner`, e-mail, push ou agendamento adicional foi integrado ou disparado. O aviso guardado no ERP não é uma promessa de notificação no celular com o app fechado.

## Base de cálculo

Somente vendas `ACTIVE`, por `sales.finalAmount`, e implantações/ajustes `APPROVED`, por `historicalRevenueAdjustments.amount`. Os valores DECIMAL são lidos como strings, validados e somados em centavos inteiros (`BigInt`), sem multiplicar itens novamente nem usar ponto flutuante.

O ano é civil no fuso `America/Sao_Paulo`: vendas desde `2026-01-01 03:00:00` UTC até antes de `2027-01-01 03:00:00` UTC, limitadas ao instante observado. Ajustes usam a data de negócio de 2026 até o dia corrente de São Paulo. Cancelados, rascunhos, outros anos, datas futuras, outras empresas, outras receitas e Consumo não entram. Vendas internas de transferência entre empresas usam outra tabela e não são somadas como vendas externas ao consolidado.

## Identificação da venda: critério auditável

A atribuição não usa simplesmente a última `saleDate` ou o ID que chamou o detector. Uma consulta SQL consistente reúne as duas fontes e calcula o acumulado por **ordem de registro no ERP**: `sales.createdAt` e, para históricos, `approvedAt` com fallback `createdAt`. Em empate de timestamp, históricos vêm antes das vendas, seguidos do ID crescente dentro da fonte. O primeiro lançamento que leva o acumulado de abaixo do alvo para igual ou acima é o registro destacado. A interface informa **“Apurado pela ordem de registro no ERP.”**

A mesma consulta fornece os totais das duas empresas e os acumulados antes/depois; uma pré-checagem agregada apenas evita a consulta de atribuição quando ainda falta faturamento. Não se mistura o total da pré-checagem com dados de uma leitura posterior. Alteração concorrente que elimine o cruzamento ou reduza o total válido abaixo do alvo não gera snapshot nessa leitura.

O snapshot v2 guarda referência da venda/pedido, empresa, canal, plataforma explicitamente armazenada, valor, competência/data da venda, registro, acumulados e tipo da operação que acionou a observação. Não copia cliente, notas ou itens. Não infere iFood ou 99Food pelo número do pedido. Pedido antigo importado hoje mantém sua data antiga, enquanto **“Marco registrado em”** mostra a primeira observação do alcance no ERP. Se o registro de cruzamento for uma implantação, o título é **“Implantação que completou o marco”**, nunca uma venda inventada.

### Limitações factuais

A ordem acima é uma apuração determinística do conjunto financeiro válido observado, **não um log transacional da história de cada alteração**. Timestamps legados têm precisão de segundos; o desempate não prova qual transação concorrente terminou primeiro. Correções e importações retroativas anteriores ao alcance podem alterar qual registro aparece na reconstrução do acumulado. O horário de observação não deve ser apresentado como hora exata da transação que causou o cruzamento.

Os fluxos existentes de venda regular/Salão/importador iFood usam várias gravações, não uma transação única por conclusão. Os novos hooks foram colocados após os passos de sucesso correspondentes; essa entrega não refatora sua atomicidade ou regras de estoque. O total continua usando `sales.status = ACTIVE`, conforme a base de faturamento aprovada. Escritas por scripts ou caminhos futuros não instrumentados podem ser detectadas na próxima operação instrumentada ou no próximo acesso elegível.

Se ocorrer falha da detecção nativa, o próximo evento ou a consulta protegida poderá recuperar o alcance. Não há monitor externo contínuo nem garantia de gravação visual/exata sob falhas arbitrárias. Não se altera silenciosamente a venda para garantir sucesso de um aviso.

## Permissões e PIN

`poll` e `ack` continuam em `protectedProcedure`, com identidade, bloqueio, sessão individual e corte diário às 04h. O servidor exige administrador não bloqueado e vínculos administrativos reais nas duas empresas ativas, cobrindo todas as filiais ativas. Não confia em usuário, empresa, venda ou valor enviados pelo navegador para decidir o marco. A atribuição é calculada pelo servidor.

A tela reforça essa proteção: exige cargo global **ADM** na identidade de `auth.me`, `blocked === false`, identidade igual à liberada pelo gate e vínculos ADM nas duas empresas. Usuário operacional não monta a consulta do aviso, mesmo que tenha vínculos empresariais marcados como ADM. A autorização de servidor já existia e foi preservada, sem alteração de cargo ou permissões dos usuários. O SQL real de autorização foi executado em banco isolado em memória com 17 testes de cargo, bloqueio, empresa inativa, vínculo faltante/não ADM e cobertura global/específica das filiais ativas.

O detector nativo não depende da sessão de um administrador: executa somente no backend ao concluir uma operação já autorizada e **não devolve dados combinados ao operador**. A resposta das vendas e importações continua a mesma. Não utiliza `productionReadProcedure`, não amplia acesso financeiro KDS e não apresenta consolidado em páginas públicas ou terminais de produção.

## Notificação única e confirmação posterior

O alcance é registrado uma única vez por atualização condicional `ARMED → REACHED`, com fotografia durável do total e da atribuição. Uma queda posterior por cancelamento não rearma o aviso, não troca a venda destacada nem reescreve o snapshot. Fotografias v1 já registradas continuam aceitas, sem inventar atribuição retroativa.

A confirmação é **individual por administrador**. Cada um recebe o aviso e clica em **Entendido**. Após confirmação no servidor, ele não volta em novas navegações, logins, dispositivos ou abas daquele usuário. Confirmar para Gabriel não apaga o aviso pendente para Ricardo, nem o inverso.

A posse temporária de 120 segundos, renovada pela consulta, evita apresentação simultânea em duas abas/dispositivos do mesmo usuário. O aviso se oculta ao bloquear, perder permissão, ficar invisível ou expirar a posse. Fechar a aba ou sair sem clicar em Entendido não confirma leitura: ele continua pendente para o próximo acesso, após a posse anterior expirar. Em celular/viewport curta, há limite de altura com rolagem dentro do aviso, mantendo o botão acessível.

A detecção só ocorre em 2026. Um marco já registrado permanece disponível para confirmação após a virada, sem somar faturamento de 2027. Um marco ARMED não é forçado retroativamente em 2027.

## Dados e implantação

A migração original `drizzle/0014_annual_revenue_milestone.sql` adicionou apenas `annualRevenueMilestones`, `annualRevenueMilestoneReceipts` e a configuração ARMED. A ampliação reutiliza `breakdownJson`; **não exige nova migração** e não escreve em vendas, estoques, históricos, metas, autorizações ou PINs. Apenas o primeiro snapshot do marco e os recibos de apresentação/confirmação podem ser gravados em uso real.

Rascunhos de Promoções/KDS permanecem no stash de 25/11/2026. O checkpoint de backup `80dbc0c7` e sua automação/janela não foram alterados.

## Consulta real de referência

Conferência somente leitura em **27/11/2026 às 08h07 de Brasília**, sem chamar detector, `poll` ou `ack`:

| Empresa | Vendas válidas | Implantações aprovadas | Total de 2026 |
|---|---:|---:|---:|
| Adega Beira Rio | R$ 931.806,90 | R$ 17.770,25 | R$ 949.577,15 |
| A Brasa | R$ 47.126,90 | R$ 1.476,93 | R$ 48.603,83 |
| Consolidado | R$ 978.933,80 | R$ 19.247,18 | **R$ 998.180,98** |

Faltavam **R$ 1.819,02** nessa consulta. O controle estava ARMED, sem snapshot e com zero recibos; nenhum alerta real foi disparado ou confirmado. Gabriel Morais e Ricardo Pereira eram elegíveis pelos vínculos atuais. Os valores não são uma promessa para o instante da publicação.

A consulta CTE/window de atribuição foi executada no banco real somente por SELECT às 08h10: zero cruzamentos do alvo real, tipos DECIMAL como string e IDs numéricos confirmados. Uma consulta diagnóstica com alvo menor validou somente os tipos e o formato UTC de uma linha; não criou ou modificou marco e não representa uma venda real de R$1 milhão.

## Validação e entrega

**759 testes focados aprovados em 31 arquivos**, incluindo 43 testes do detector, 25 testes UI e 17 testes do SQL real de autorização em memória, integração com apresentação/recibos, precisão, concorrência CAS, registro sem administrador conectado, importação retroativa, implantações, cancelados/futuros/empresa 3, confirmação posterior em 2027, autorização, wrapper seguro e contratos dos hooks. Regressões de Consumo, plataforma, PIN, transições, importador e Salão incluídas. **Build final de produção aprovado**, após remoção dos dois arquivos temporários de QA do projeto. Comparação normalizada de TypeScript confirmou os mesmos **52 diagnósticos legados**, nenhum adicionado ou removido.

QA de navegador usa somente APIs fictícias: nenhum poll antes do PIN; destaque após desbloqueio; mesma montagem na navegação; uma confirmação e ausência após foco; ocultação no bloqueio e nenhum reaparecimento após novo desbloqueio. Capturas de desktop 1440×900 e celular 390×844 conferidas, com pedido e totais explicitamente simulados. A concorrência de banco foi testada em adaptador em memória; não se criaram vendas ou recibos reais. Impressão física não foi executada.

Na personalização, novo QA confirmou cargo operacional com vínculos ADM sem aviso e **zero polls financeiros**, ADM sem aviso antes do PIN, logo carregado após desbloqueio e uma única confirmação sem reaparecimento após foco. KDS permaneceu sem aviso. Não houve consulta financeira nem disparo/confirmação do marco real nesta rodada; a referência financeira acima mantém seu horário original.

A ativação operacional depende de **publicação do checkpoint desta entrega**. Primeiro alcance e confirmação reais permanecem pendentes. Esta documentação e as evidências de QA não provam implantação ou entrega de aviso em produção.
