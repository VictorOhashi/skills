# Execucao do painel

O script `scripts/council-panel.mts` concentra a resolucao deterministica de slots, validacao de capacidades, verificacao de integridade do checkout (arquivos rastreados, staged, nao rastreados nao ignorados pelo Git e submodulos), isolamento de revisores na Rota 2 e publicacao atomica de `review.md` e `runtime.json`. Substitua `<host>` pelo valor da secao da harness ao fim de `SKILL.md`.

## Rota 1: Subagentes orquestrados

Use esta rota quando a sessao dispuser das ferramentas de orquestracao indicadas na secao da harness.

1. Salve o JSON de capacidades retornado pela plataforma em um arquivo regular temporario fora do repositorio. Se o painel incluir `claude`, consulte as capacidades tambem com `search: "opus"` e, no arquivo salvo, substitua a entrada `claudeAgent` de `providers` pela dessa busca: a lista padrao omite modelos, e o script recusa escolher o Opus mais recente a partir de uma lista incompleta.
2. Resolva os slots e capture o snapshot do checkout antes de disparar os revisores:

   ```bash
   node <pasta da skill>/scripts/council-panel.mts plan \
     --repo <caminho absoluto do checkout> \
     --host <host> \
     --runtime t3 \
     --capabilities <capacidades.json> \
     --snapshot-out <snapshot-antes.json>
   ```

3. Para cada slot em `slots`, dispare um subagente somente leitura em paralelo usando exatamente `slot.t3Target`, enviando `reviewerInstructions`, `slot.lensDirective` e o briefing da rodada (`references/briefing.md`).
4. Aguarde a conclusao de todos os subagentes (sem polling), salve o JSON de resultados (lista de `{ slotId, status, childThreadId, providerInstanceId, executedModel, options, summary, error }`) fora do repositorio e registre a rodada:

   ```bash
   node <pasta da skill>/scripts/council-panel.mts record-t3 \
     --repo <caminho absoluto do checkout> \
     --host <host> \
     --round-dir <pasta do run>/r<n> \
     --before <snapshot-antes.json> \
     --results <resultados-t3.json>
   ```

**Nota:** nesta rota, a plataforma impoe modo somente leitura apenas por instrucao (`isolation: "t3-prompt-only"`), sem sandbox de escrita dedicado por filho; o snapshot cobre arquivos rastreados, staged, nao rastreados nao ignorados e submodulos, sem detectar arquivos ignorados pelo Git nem edicoes revertidas antes da coleta.

## Rota 2: CLI isolado

Use esta rota quando a sessao nao dispuser das ferramentas de orquestracao da Rota 1.

1. Salve o briefing da rodada em arquivo temporario fora do repositorio e grave evidencias apenas em `<pasta do run>/r<n>/evidence/`.
2. Execute o painel inteiro em paralelo pelo script (ele valida a configuracao, verifica integridade do checkout antes e depois, isola cada processo em leitura, mantem os pareceres em memoria ate todos concluirem e grava `review.md` e `runtime.json`):

   ```bash
   node <pasta da skill>/scripts/council-panel.mts run \
     --repo <caminho absoluto do checkout> \
     --host <host> \
     --round-dir <pasta do run>/r<n> \
     < <briefing.txt>
   ```

## Codigos de saida e verificacao

- `0`: painel concluido (`status: "ready"` em `plan`, ou `"complete"` / `"partial"` em `run` e `record-t3`). Em `"partial"`, siga com os pareceres de `ok: true` e **relate** cada slot `ok: false` sem substituir a harness silenciosamente.
- `1`: nenhum revisor concluiu (`status: "failed"`; **pare** e **escale** os erros de `results` ao usuario) ou erro de uso/validacao do CLI (mensagem em `stderr`).
- `2`: repositorio sem configuracao (`status: "not_configured"`); volte ao passo 1 de `SKILL.md`.
- `3`: slot indisponivel na validacao de capacidades (`status: "unavailable"`); **relate** `unavailable` sem substituir silenciosamente e continue apenas se houver slots validos em `slots`, ou **escale** se nenhum puder rodar.
- `4`: o checkout foi alterado durante a rodada (`status: "checkout_modified"`); descarte a rodada, **relate** `changes` e **pare**.
- Leia `review.md` de cada slot com `ok: true` e confira `modelVerification`, `confirmedModel`, `effortVerification`, `confirmedEffort` e `isolation` no JSON retornado (ou em `runtime.json`); **relate** explicitamente qualquer valor nao confirmado (`unconfirmed-by-cli` ou `unconfirmed-by-t3`).
