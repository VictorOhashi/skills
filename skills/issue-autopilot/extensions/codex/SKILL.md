## Codex

Triador: sessao somente leitura pelo executor compartilhado, uma por issue, com o papel `issue-reviewer`. Crie a pasta `<rodada>/triage/` antes da primeira issue e passe o briefing preenchido de [references/card.md](references/card.md) pela entrada padrao:

```bash
node {{SCRIPTS_DIR}}/codex-review.mts issue-reviewer <rodada>/triage/<numero> --repo <checkout> < <briefing temporario>
```

Leia a ficha no `review.md` quando o executor confirmar o isolamento. Sem essa confirmacao, deixe a issue de fora com o motivo "triagem sem isolamento".

Dentro do T3 Code:

- Implementacao, varredura, conferencia da origem e filtro de threads da fonte leftovers: siga [references/t3.md](references/t3.md).
- Prova: subagente nativo, um por PR, com o briefing preenchido de [references/proof-briefing.md](references/proof-briefing.md).

Fora do T3 Code: siga o fallback do nucleo para implementacao e prova.
