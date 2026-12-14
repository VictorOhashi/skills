## Claude Code

- Triador: agente `issue-reviewer`, pela ferramenta de subagentes, em primeiro plano, um por issue e ate 3 ao mesmo tempo. O prompt e o briefing preenchido de [references/card.md](references/card.md).
- Dentro do T3 Code:
  - Implementacao, varredura, conferencia da origem e filtro de threads da fonte leftovers: siga [references/t3.md](references/t3.md).
  - Prova: subagente `general-purpose`, pela ferramenta de subagentes, com `run_in_background: false`, um por PR. O prompt e o briefing preenchido de [references/proof-briefing.md](references/proof-briefing.md).
- Fora do T3 Code: siga o fallback do nucleo para implementacao e prova.
