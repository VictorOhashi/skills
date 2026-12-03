## Codex

- Harness principal (`--host`): `codex`.
- Modelo de subagente desta harness: `gpt-6.2-sol` com esforco `medium`.
- Siga [execution.md](references/execution.md) usando `--host codex`. Dentro do T3 Code, use a Rota 1 (`delegate_task`); fora do T3 Code, use a Rota 2 (`council-panel.mts run`, que aplica sandbox `read-only`, `approval=never` e teste de escrita `denied` no Codex).
