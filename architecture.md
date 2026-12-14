# Arquitetura ABRWF — continuidade do projeto

O projeto existente usa React 19, Tailwind 4, Express, tRPC 11, Drizzle e MySQL/TiDB. O comando de desenvolvimento permanece `pnpm dev`, com servidor em 3000 no gerenciamento Webdev. O banco gerenciado é compartilhado entre prévia e produção; testes de escrita usam ambiente isolado. Mantêm-se framework, dependências, repositório, domínios e identidade visual aprovados. Documentação estrutural anterior permanece em `docs/ARQUITETURA-MULTIEMPRESA.md` e demais guias existentes.

## Importação iFood

`server/routers/ifoodImport.ts` reconstrói pedidos a partir dos arquivos originais e normaliza preços com `server/ifoodPricing.ts`. `ifoodImportedOrders.ifoodOrderId` possui índice único no banco e identifica o UUID completo; `sales.platformOrderId` guarda o número curto exibido ao operador.

A unidade atômica é um pedido: reserva do UUID, venda, itens, movimentos, atualização aditiva de estoque e conclusão do vínculo pertencem à mesma transação. A unicidade do UUID coordena processos/abas sem depender de memória local. Nenhuma nova tabela ou migração é necessária para esta proteção. Efeitos opcionais de notificação são executados após commit.

O saneamento do incidente de 14/12 é uma ferramenta operacional restrita aos IDs documentados, com snapshot anterior, validação de invariantes, locks e auditoria em transação. Não é um endpoint público nem uma rotina de exclusão geral. O estoque é aumentado apenas pela quantidade efetivamente duplicada; operações legítimas posteriores são preservadas.

## Apresentação e segurança

Reutilizar integralmente o layout e a linguagem existentes do importador. A guarda síncrona na tela evita reentrada no mesmo componente; a transação fornece a garantia entre instâncias. Login individual, PIN, corte diário, isolamento empresarial e notificações administrativas não são redesenhados nesta entrega.

## Publicação após migração

O contrato ausente de container foi acrescentado sem substituir arquivos existentes: Dockerfile com Node 22/pnpm 10.4.1, instalação congelada pelo lockfile e comandos atuais de build/produção. O mesmo servidor serve o frontend compilado e a API; readiness reutiliza a rota pública de capacidades de backup. Somente uma lista fechada de configuração pública é preenchida a partir do ambiente no início do container, mantendo o código de login existente e evitando dependência de credenciais privadas durante compilação. A construção hospedada continua sendo validada pela publicação, não pelo build local.
