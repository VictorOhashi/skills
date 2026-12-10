# Prova por tipo de mudanca

Cada prova registra o que rodou, onde e o resultado observado. Rode tudo localmente, com dados sinteticos. Os comandos de subir servico, banco e testes vem das instrucoes do repositorio.

| Tipo | Prova | Como |
| --- | --- | --- |
| Regra de negocio ou bug de backend | Teste que falha na base e passa no head | `red-green` com o teste da mudanca em `--keep`. |
| API ou endpoint | Registro de requisicoes reais na base e no head | Suba o servidor local nos dois commits, faca as mesmas requisicoes e compare as respostas. Guarde metodo, rota, status e o trecho do corpo que mudou. |
| Migracao ou dados | Aplicar e desfazer a migracao num banco local descartavel | Registre o schema antes e depois, a contagem de linhas afetadas e o tempo. Sem volta possivel, declare isso no bloco. |
| Job, fila ou integracao | Execucao local com entrada sintetica | Registre a entrada, o log estruturado do caminho alterado e a saida observada. Integracao externa usa o mock ou sandbox do repositorio. |
| Desempenho | Medida antes e depois | Siga [Medidas](../../implementation/references/evidence.md). Registre carga, repeticoes e variacao. |
| UI | Prints antes e depois; video curto quando a mudanca for interacao | Siga `pr-prints`. |
| CLI, script ou tooling | Saida do comando na base e no head | Registre o comando e o trecho da saida que mudou. |
| Refatoracao sem mudanca de comportamento | Mesmos testes verdes na base e no head | Rode a suite afetada nos dois commits. Declare "sem mudanca de comportamento". |
| Documentacao | Sem prova executavel | Declare o tipo; links e exemplos citados resolvem. |

## Registros

- Recorte o registro ao trecho que prova o criterio. Nao cole log inteiro.
- Remova tokens, cookies, chaves, e-mails e qualquer dado de pessoa real antes de publicar.
- Um registro sem a base mostra so que o head funciona; quando a base puder rodar, compare as duas.

## Criterios de aceite

Quando houver issue ou ficha com criterios de aceite, ligue cada criterio a uma prova. Criterio sem prova fica pendente no bloco.
