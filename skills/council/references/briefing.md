# Briefing da rodada

Envie este texto a cada revisor do painel (acrescentando a `lensDirective` devolvida pelo plano quando o revisor rodar via subagente orquestrado):

```text
Review only as an independent council member. Do not edit files, commit, push, publish, or delegate.
Repository (absolute path, read-only): <repo>
Scope: <branch/base/diff or files/plan/UI under review>. Out of scope: <limits>.
User decisions (do not reopen): <decisions already confirmed by the user>.
Captured evidence (read-only paths inside `<run>/r<n>/evidence/`, e.g., `diff.patch`, screenshots, specs): <artifact paths>.
Applicable repo/profile constraints: <rules that apply to this work>.

Verifiable criteria:
- C1 [spec|standards]: <observable, falsifiable condition>
- C2 [spec|standards]: <observable, falsifiable condition>

Instructions:
- Inspect the real code, callers, tests, or captured evidence before judging.
- Never assign numeric scores. Judge each criterion strictly as PASS, FAIL, or UNVERIFIED.
- Every finding must include concrete evidence (file:line, symbol/flow, or evidence path) and an explicit verification or reproduction step the orchestrator can execute.
- Mark missing evidence as UNVERIFIED instead of guessing.
- Skip pure style nitpicks unless they violate a stated criterion.

Reply format:
## Criteria
- C1: PASS | FAIL | UNVERIFIED — <concrete evidence>

## Findings
- F1 [blocker|should|nit] [spec|standards] [C1|general] <file:line or artifact> — <claim and impact>. Verify: <exact command, test case, or reproducible check>.

## Limitations
- <what could not be inspected or verified>
```

Em rodadas de reavaliacao (`r2+`), salve o delta em `<run>/r<n>/evidence/delta.patch` e inclua no briefing:
- Caminho absoluto de `delta.patch` e resumo das correcoes verificadas.
- Registro dos achados anteriores (`fixed`, `disagree` com evidencia, `deferred` com motivo) pedindo status `resolved` ou `still open` por ID.
