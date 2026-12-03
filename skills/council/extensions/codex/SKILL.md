## Codex

- Harness principal (`--host`): `codex`.
- Modelo de subagente desta harness: `gpt-6.2-sol` com esforco `medium`.
- Siga [execution.md](references/execution.md) usando `--host codex`. Dentro do T3 Code, use a Rota 1 (`orchestrator_capabilities` e `delegate_task`; apos a conclusao, leia os metadados uma vez via `task_status` para alimentar `record-t3`); fora do T3 Code, use a Rota 2 (`council-panel.mts run`).
