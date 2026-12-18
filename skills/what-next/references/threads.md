# Threads no T3 Code

Inventario e retomada de threads em todas as maquinas ligadas ao T3 Code.

**Atencao:** maquina com `access: approval-required` pede aprovacao do usuario a cada chamada. Avise antes de comecar o inventario.

## Inventario

1. Chame `t3_environment_links`. Inventarie a maquina atual e cada maquina `reachable`, passando o `environmentId` dela. Maquina expirada ou sem resposta deixa a cobertura parcial.
2. Em cada maquina, liste as threads ativas: `t3_thread_list` com `allProjects: true` e `statuses` `running`, `queued`, `starting` e `preparing`. Depois, pagine a lista sem filtro de status ate a primeira thread atualizada antes do limite de inatividade.
3. Para cada thread dessas listas, ligue os PRs de `pullRequests` e as issues de `list_thread_issues` aos itens.
4. Para cada item ainda sem thread, chame `t3_thread_search` em cada maquina com a URL, depois `owner/repo#numero` e, em PR, a branch. Use a primeira busca com resultado que cite o item e nao rode as seguintes.
5. Chame `t3_thread_read` nas threads ligadas a itens fora de espera que nao estao em execucao: a ultima mensagem diz se a thread parou com pergunta ao usuario. Leia mais mensagens so nas threads de itens bloqueados.

Thread com status `waiting`, `waitingForInput: true`, `settled: true` ou `snoozed: true` nao e thread ativa; a de `waiting` ou `waitingForInput` espera o usuario. Use o campo `link` da thread, sem alterar, ao citar a thread no quadro.

## Retomada

- Thread existente que parou no meio: envie o pedido de retomada com `t3_thread_send`, na maquina dela.
- Item sem thread: abra uma thread com `t3_thread_launch` no projeto do repositorio do item. O prompt cita a URL do item e pede para vincular a thread ao item.
- Cite no relatorio o `link` de cada thread usada ou aberta.
