# Execucao do painel (T3 Code e CLI)

O painel usa o mesmo contrato deterministico dentro e fora do T3 Code, escolhendo a rota conforme as ferramentas disponiveis na sessao. Substitua `<host>` pelo valor fixado na secao da harness ao fim de `SKILL.md`.

## Rota 1: Dentro do T3 Code

Use esta rota quando a sessao tiver acesso as ferramentas de orquestracao do T3 Code (`orchestrator_capabilities` e `delegate_task`).

**Nota:** `delegate_task` impoe modo somente leitura por instrucao, sem sandbox de escrita dedicado por filho. Confira o estado do checkout antes e depois da rodada.

1. Registre `git -C <repo> status --porcelain` (e `git -C <repo> diff` se houver mudancas em andamento) antes de disparar os delegados.
2. Chame `orchestrator_capabilities` (uma vez por thread) e salve o JSON retornado em um arquivo regular temporario fora do repositorio.
3. Resolva e valide os slots do painel com o script deterministico (`--capabilities` e obrigatorio no modo `t3`):

   ```bash
   node <pasta da skill>/scripts/council-panel.mts plan \
     --repo <caminho absoluto do checkout> \
     --host <host> \
     --runtime t3 \
     --capabilities <arquivo-capabilities.json>
   ```

   - Codigo `2` (`not_configured`): volte ao passo 1 de `SKILL.md` para configurar o repositorio.
   - Codigo `3` (`unavailable`): confira `unavailable` no JSON. Nunca substitua silenciosamente a harness ou o modelo indisponivel; **relate** os slots indisponiveis e continue apenas se houver slots validos em `slots`, ou **escale** se nenhum puder rodar.
4. Para cada slot em `slots`, dispare um `delegate_task` novo em paralelo usando exatamente `slot.t3Target` (`providerInstanceId`, `model`, `options`). Envie no `task`:
   - `reviewerInstructions` do JSON do plano;
   - `slot.lensDirective`;
   - o briefing completo da rodada (`references/briefing.md`), com o caminho absoluto do repositorio e das evidencias em `<run>/r<n>/evidence/`.
5. Aguarde a conclusao dos delegados (seguindo o `next` retornado pelo T3, sem polling). Confira novamente `git -C <repo> status --porcelain` e o diff do checkout; se algum delegado alterou arquivos, descarte a rodada, relate a violacao e **pare**.
6. Salve cada parecer em `<run>/r<n>/<slotId>/review.md` e grave `<run>/r<n>/<slotId>/runtime.json` com `slotId`, `harness`, `lens`, `providerInstanceId`, `model`, `effort`, `route: "t3"`, `isolation: "t3-prompt-only"`, `childThreadId`, `ok` e `error` (se houver).

## Rota 2: Fora do T3 Code (CLI isolado)

Use esta rota quando a sessao nao tiver `orchestrator_capabilities` / `delegate_task`.

1. Salve o briefing da rodada em arquivo temporario fora do repositorio. Se houver diff ou evidencias da rodada, grave-as em `<pasta do run>/r<n>/evidence/`; o script expoe apenas essa subpasta em leitura para `claude` e `agy`, nunca os pareceres de outros slots.
2. Execute o painel inteiro em paralelo pelo script deterministico (ele valida a configuracao, isola cada processo em modo somente leitura e grava `runtime.json` e `review.md` em `<run>/r<n>/<slotId>/`):

   ```bash
   node <pasta da skill>/scripts/council-panel.mts run \
     --repo <caminho absoluto do checkout> \
     --host <host> \
     --round-dir <pasta do run>/r<n> \
     < <briefing.txt>
   ```

   - Codigo `2` (`not_configured`): volte ao passo 1 de `SKILL.md` para configurar o repositorio.
   - Codigo `1` (`failed`): nenhum revisor concluiu; **pare** e **escale** os erros de `results` ao usuario.
   - Codigo `0` com `status: "partial"`: siga com os pareceres de `ok: true` e **relate** cada slot com `ok: false` sem substituir a harness silenciosamente.
3. Leia os arquivos `review.md` retornados em `results` e confira `model`, `confirmedModel`, `modelVerification`, `effort` e `isolation` em cada `runtime.json`.

**Nota:** Codex e Claude confirmam o modelo executado (`modelVerification: "confirmed"`). O CLI `agy` nao retorna o modelo efetivo no JSON, entao grava `modelVerification: "unconfirmed-by-cli"`; **relate** essa limitacao no resumo final.
