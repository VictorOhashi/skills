# Prova por tipo de mudanca

Cada prova registra o que rodou, onde e o resultado observado. Rode tudo localmente, com dados sinteticos. Os comandos de subir servico, banco e testes vem das instrucoes do repositorio.

| Tipo | Prova | Como |
| --- | --- | --- |
| Regra de negocio ou bug de backend | Teste que falha na base e passa no head, e o Impacto | `red-green` com o teste da mudanca em `--keep`. |
| API ou endpoint | Requisicoes reais na base e no head, e o Impacto | Suba o servidor local nos dois commits, faca as mesmas requisicoes e compare as respostas. Guarde metodo, rota, status e o trecho do corpo que mudou. |
| Migracao ou dados | Aplicar e desfazer a migracao num banco local descartavel | Registre o schema antes e depois, a contagem de linhas afetadas e o tempo. Sem volta possivel, declare isso no Risco. |
| Job, fila, cache ou integracao | Execucao local com entrada sintetica, e o Impacto | Registre a entrada, o log estruturado do caminho alterado e a saida observada. Integracao externa usa o mock ou sandbox do repositorio. |
| UI | Prints e video no head avaliado | Siga `pr-prints`. |
| CLI, script ou tooling | Saida do comando na base e no head | Registre o comando e o trecho da saida que mudou. |
| Refatoracao sem mudanca de comportamento | Mesmos testes verdes na base e no head | Rode a suite afetada nos dois commits. Declare "sem mudanca de comportamento". |
| Documentacao | Sem prova executavel | Declare o tipo; links e exemplos citados resolvem. |

Mudanca sem efeito em comportamento (documentacao, comentario, refatoracao com os mesmos testes verdes) leva so a Prova e o Risco, sem video nem Impacto.

## Impacto

Vale para toda mudanca que altera o trabalho do backend: endpoint, query, job, fila, cache, chamada externa ou chamada de LLM.

1. Defina a carga sintetica que exercita o caminho alterado e rode a mesma carga na base e no head, localmente. Siga [Medidas](../../implementation/references/evidence.md).
2. Meca o que a mudanca altera, pelo instrumento mais barato que conta:
   - chamadas externas e queries por operacao: contador ou spy do teste, ou log local;
   - latencia p50 e p95, com o numero de repeticoes;
   - tamanho de payload ou memoria, quando a mudanca guarda ou carrega mais dados;
   - tokens e custo estimado por operacao, em chamada de LLM.
3. Escreva a tabela Impacto: medida, base, head e carga. Medida que nao roda localmente fica pendente, com o motivo.
4. Se o fluxo de chamadas mudar (chamada nova, removida ou reordenada, ou cache novo), desenhe um diagrama de sequencia `mermaid` antes e depois.

**Atencao:** metrica de producao so pela ferramenta de observabilidade somente leitura que o repositorio ou o ambiente oferecem, e so numeros agregados (taxa, contagem, percentil), nunca registro de pessoa. Ela dimensiona o impacto ("o endpoint recebe N req/min, entao +1 query vira X por dia") e nao substitui a medida base e head. Registre a consulta e a janela na Reproducao.

## Secao Prova

Uma linha por criterio de aceite, nesta forma: `- <estado> <tipo> <criterio>: <resultado em poucas palavras>`.

| Estado | Sentido |
| --- | --- |
| ✅ | Provado no head avaliado. |
| ⏳ | Pendente; o resultado diz o motivo. |

| Tipo | Prova |
| --- | --- |
| 🧪 | Teste. Diga "falha na base, passa no head" so com `red-green` em `proved`; teste so do head diz "passa no head". |
| 🎬 | Video ou prints do corpo. |
| 📈 | Medida da tabela Impacto. |
| 🔁 | Requisicao ou execucao na base e no head. |
| 📄 | Leitura de contrato, documento ou configuracao. |

Exemplo: `- ✅ 🧪 Pedido cancelado nao entra no total: falha na base, passa no head`.

- Criterio sem prova fica ⏳. Nao junte dois criterios numa linha.
- Cite numero, nao mecanismo: "38 chamadas na base, 8 no head", nao o comando que mediu.

## Secao Reproducao

Dentro de `<details>`, uma linha por prova: comando exato, onde rodou e resultado, so do head atual. Inclua o veredito do `red-green` e a primeira linha da falha do `red`. A cada head novo, substitua a secao.

## Registros

- Recorte o registro ao trecho que prova o criterio. Nao cole log inteiro.
- Remova tokens, cookies, chaves, e-mails e qualquer dado de pessoa real antes de publicar.
- Um registro sem a base mostra so que o head funciona; quando a base puder rodar, compare as duas.
