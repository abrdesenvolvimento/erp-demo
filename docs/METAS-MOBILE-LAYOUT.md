# Metas — contenção de largura e fundo

Correção de 27/11/2026, após relato de faixa azul-petróleo à direita no iPhone.

## Diagnóstico confirmado

Com dados fictícios na tela real de Metas, a tabela comparativa gerava largura rolável além do viewport. O conteúdo absoluto de acessibilidade escapava do contêiner `overflow-x-auto`, cujo containing block era o inset externo. Acrescentar `relative` ao contêiner local eliminou o excesso sem retirar caption/rótulos acessíveis ou esconder a rolagem da página inteira. Retirar apenas o caption não resolveu.

O `body` mantinha `background: #114352` em CSS fora de cascade layer, prevalecendo sobre a cor de fundo definida na camada base do tema. A largura excedente expunha essa cor. Agora usa `var(--background, #114352)`: acompanha o tema após carregar o CSS e mantém o fallback inicial; login/PIN conservam seu próprio gradiente.

Em tablet, o mínimo intrínseco do inset flex ainda ampliava o documento. `min-w-0` no SidebarInset corrigiu esse caso sem modificar DashboardLayout, menu ou main interno.

## Alterações mínimas

- `GoalComparison.tsx`: `relative overflow-x-auto` no contêiner da tabela.
- `client/index.html`: fundo do body por variável de tema com fallback preservado.
- `ui/sidebar.tsx`: `min-w-0` no SidebarInset.
- `server/metas-ui.test.ts`: três contratos novos; nove testes no arquivo.

## Evidência geométrica

Iframes novos, componentes reais e APIs inteiramente fictícias. Chromium desktop reserva 15px para scrollbar; a largura útil é, portanto, menor que a configurada. Isso não representa uma borda do sistema.

| Largura configurada | Viewport útil | Documento antes | Documento final |
| --- | --- | --- | --- |
| 320px | 305px | 471px | 305px |
| 393px | 378px | 471px | 378px |
| 768px | 753px | 835px após correção da tabela, antes de min-w-0 | 753px |
| 1440px | 1425px | 1425px | 1425px |

Na rodada final, a tabela manteve rolagem local (scrollLeft 100px em 320/393px e 73px em 768px). Desktop não precisava de rolagem. Metas vazias: 378/378px. PIN a 393px: 393/393px, composição de aniversário preservada. Body acompanhou o tema claro e a classe dark no DOM fictício. Capturas móvel/desktop conferidas, sem refinar o visual aprovado.

## Validação e limites

786 testes focados em 35 arquivos aprovados, incluindo segurança/PIN, Consumo, origem de Delivery, backup, Metas anual e aviso de faturamento. Build final aprovado após remover os dois arquivos temporários de QA do projeto. TypeScript global permanece com os mesmos 52 diagnósticos preexistentes, comparados sem linha/coluna; zero adicionados ou removidos. Não é uma aprovação da suíte global completa.

Uma tentativa adicional com `goals-closing.test.ts` revelou sete falhas legadas: contexto `admin-test` sem sessão real e helper de banco não mockado, recusado pela segurança antes de CRUD financeiro. Não houve escrita financeira nem delete executado; o arquivo foi excluído da regressão isolada e não foi repetido. A segurança não foi flexibilizada.

Nenhuma migração ou mudança de dados, financeiro, estoque, permissões, PIN, aviso de R$1 milhão ou backup. Promoções/KDS permanecem no stash de 25/11. Um excesso horizontal próprio do KDS observado em QA não foi redesenhado nesta correção; não se afirma correção global de todos os módulos.

Harness, medidas e relatório de validação foram preservados fora do projeto em `/home/ubuntu/qa-evidencias/`, sem serem incorporados ao build. O navegador de QA não usou APIs financeiras reais. Publicação desta correção e confirmação no iPhone/Safari do usuário permanecem pendentes; testes em largura móvel não substituem essa confirmação nativa.
