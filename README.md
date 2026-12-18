# Agent skills

Catalogo de Agent Skills (`skills/<skill>/SKILL.md`) para Claude Code, Codex e Antigravity.

As skills nao funcionam copiando a pasta como esta. Um build junta `SKILL.md` com a extension da harness alvo, descarta as outras extensions e os testes de `scripts/`, e instala a pasta `scripts/` compartilhada uma vez. Em `SKILL.md`, `{{SCRIPTS_DIR}}` vira o caminho absoluto dessa pasta instalada.

## Catalogo

| Skill | O que faz |
| --- | --- |
| [`ban-bad-patterns`](skills/ban-bad-patterns/SKILL.md) | Aponta e corrige desvios de convencao, ferramenta e padrao de desenho, e convencoes que custam mais do que entregam. |
| [`ban-bad-ui`](skills/ban-bad-ui/SKILL.md) | Aponta e corrige desvios da UI e falhas do design system. |
| [`ban-comments`](skills/ban-comments/SKILL.md) | Remove comentarios que nao se justificam em arquivos de codigo. |
| [`ban-docs`](skills/ban-docs/SKILL.md) | Remove e realoca documentacao em Markdown que nao muda o que o leitor faz. |
| [`ban-legacy`](skills/ban-legacy/SKILL.md) | Aponta e retira codigo legado, migrando chamadores. |
| [`ban-tests`](skills/ban-tests/SKILL.md) | Aponta e retira testes que nao protegem uma regra do produto e acelera ou estabiliza testes lentos e instaveis. |
| [`council`](skills/council/SKILL.md) | Painel paralelo de revisores independentes (multi-harness/multi-modelo) por criterios verificaveis de aceite. |
| [`github-read`](skills/github-read/SKILL.md) | Le issue ou PR do GitHub inteiro para uma pasta local. |
| [`implementation`](skills/implementation/SKILL.md) | Causa raiz, tipagem forte, migracao de legado e comentarios uteis. |
| [`issue-autopilot`](skills/issue-autopilot/SKILL.md) | Rodada autonoma que recebe uma lista de issues, faz a triagem e resolve das menores para as maiores, ate o PR pronto para revisao, provado por `pr-proof`. |
| [`planning`](skills/planning/SKILL.md) | Analise e plano com causa raiz, contratos e escopo controlado. |
| [`pr-format`](skills/pr-format/SKILL.md) | Titulo, corpo unico e evidencias de pull requests. |
| [`pr-prints`](skills/pr-prints/SKILL.md) | Prints e videos de mudanca visual anexados a PR ou issue. |
| [`pr-proof`](skills/pr-proof/SKILL.md) | Prova de cada PR no head atual e risco de merge pelo estrago possivel, no corpo e na label `risco:*`. |
| [`retro-repo`](skills/retro-repo/SKILL.md) | Corrige a causa de erros que agentes repetem no repositorio. |
| [`retro-skill`](skills/retro-skill/SKILL.md) | Revisa as skills pelo uso real e propoe mudancas comprovadas por eval. |
| [`review-loop`](skills/review-loop/SKILL.md) | Revisao final com revisor independente, em ate 3 rodadas. |
| [`send`](skills/send/SKILL.md) | Leva a tarefa ate o PR pronto para merge. |
| [`send-full`](skills/send-full/SKILL.md) | Leva a tarefa ate o PR mergeado. |
| [`ui-mockup`](skills/ui-mockup/SKILL.md) | Mockups fieis ao app e ao design system. |
| [`ui-principles`](skills/ui-principles/SKILL.md) | Principios de design de interface para desenhar e revisar telas: hierarquia, estados, texto, interacao, motion. |
| [`verification`](skills/verification/SKILL.md) | Menor verificacao suficiente antes de afirmar que funciona. |
| [`visual-plan`](skills/visual-plan/SKILL.md) | Planos, diagnosticos e status como diagramas e tabelas. |
| [`what-next`](skills/what-next/SKILL.md) | Triagem das issues e PRs abertos do usuario, cruzada com as threads de todas as maquinas, com um agente por bloqueio e a acao que destrava pronta. |
| [`writing-guide`](skills/writing-guide/SKILL.md) | Regras de redacao para texto executado ao pe da letra. |

## Estrutura

```text
scripts/                         # scripts compartilhados entre skills e ferramentas do catalogo (lint, eval); testes em *.test.mts
docs/                            # regras do repositorio e documentacao dos scripts
evals/triggers.json              # casos do eval de acionamento
skills/<skill>/
  SKILL.md                       # nucleo, vale em qualquer harness
  references/                    # opcional
  scripts/                       # opcional; testes em scripts/*.test.mts
  extensions/
    claude/SKILL.md              # anexado ao SKILL.md no Claude Code
    claude/agents/<name>.md      # subagente do Claude Code
    codex/SKILL.md               # anexado no Codex
    codex/agents/<name>.toml     # subagente do Codex
    antigravity/SKILL.md         # anexado no Antigravity
    antigravity/agents/<name>.md # subagente do Antigravity
```

- Regras de redacao deste repositorio: [docs/writing-guide.md](docs/writing-guide.md), que completa a skill [`writing-guide`](skills/writing-guide/SKILL.md).
- Scripts compartilhados e de skills: [docs/scripts.md](docs/scripts.md).

## Desenvolvimento

```bash
pnpm install
pnpm test
pnpm typecheck
node scripts/trigger-eval.mts    # eval de acionamento; chama o modelo
```

O CI roda `pnpm test` e `pnpm typecheck` em todo PR; `pnpm test` inclui o lint das skills. Ao mudar quais prompts devem carregar uma skill, acrescente o caso em `evals/triggers.json` e rode o eval antes e depois. Lint, eval e relatorio de uso: [docs/scripts.md](docs/scripts.md).
