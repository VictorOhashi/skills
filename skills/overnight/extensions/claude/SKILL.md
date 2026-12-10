## Claude Code

- Triador: agente `issue-reviewer`, pela ferramenta de subagentes, em primeiro plano, um por issue e ate 3 ao mesmo tempo. O prompt e o briefing preenchido de [references/card.md](references/card.md).
- Implementacao e varredura: dentro do T3 Code, siga [references/t3.md](references/t3.md). Fora dele, use a ferramenta de subagentes com `isolation: "worktree"` e `run_in_background: false`, um agente por vez. Na varredura, retome o agente da issue pelo ID guardado.
