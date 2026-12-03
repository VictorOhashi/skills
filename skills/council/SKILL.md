---
name: council
description: Painel paralelo de revisores independentes (com suporte a multiplas harnesses e modelos) que valida um trabalho por criterios verificaveis de aceite e evidencias reproduziveis, sem notas subjetivas. Tarefa propria; use somente quando o usuario invocar a skill ou pedir explicitamente um conselho ou revisao multi-modelo. Mencionar ou editar a skill nao a ativa.
---

# Conselho

Valide uma entrega, plano, arquitetura ou mudanca com um painel paralelo de revisores independentes, usando criterios verificaveis de aceite (`PASS`, `FAIL` ou `UNVERIFIED`) e comprovacao pratica de cada achado.

**Proibido:** salvar configuracao do conselho dentro do repositorio revisado; deixar um revisor editar arquivos, commitar ou publicar; substituir silenciosamente uma harness ou modelo indisponivel; aceitar achado de revisor sem evidencia verificada.

## Ativacao e permissoes

O conselho roda somente quando o usuario o pede explicitamente. Por padrao, o conselho apenas avalia, comprova achados na pratica e relata o resultado.

## 1. Configuracao do repositorio

1. Leia a configuracao do repositorio com o script local da skill:

   ```bash
   node <pasta da skill>/scripts/council-config.mts get --repo <caminho absoluto do checkout>
   ```

2. Se `configured` for `false` (primeira execucao neste repositorio) ou se o usuario pediu para configurar ou reconfigurar o conselho, pergunte ao usuario:
   - Usar **multiplas harnesses** ou **apenas 1 harness** (mesma harness principal)?
   - Se multiplas harnesses: quais entre `codex`, `claude` e `antigravity`? (minimo 2).
3. Grave a resposta fora do repositorio, na pasta de configuracoes das skills:

   ```bash
   node <pasta da skill>/scripts/council-config.mts set --repo <caminho absoluto do checkout> --mode <single|multi> [--harnesses codex,claude,antigravity]
   ```

**Nota:** worktrees do mesmo repositorio compartilham a mesma configuracao. A regra de selecao e deterministica: 1 subagente por harness disponivel (no modo `multi`, usando as harnesses selecionadas exceto a harness principal; no modo `single`, usando a harness principal), com minimo de 2 subagentes (repetindo a harness em lentes distintas quando restar apenas 1).

## 2. Contrato verificavel e evidencias

1. Feche o escopo da revisao: diff, arquivos, plano, arquitetura ou telas afetadas, o que fica de fora e decisoes ja tomadas pelo usuario.
2. Defina uma lista objetiva de **criterios verificaveis** (`C1`, `C2`...) com veredito `PASS`, `FAIL` ou `UNVERIFIED`. Nao use notas numericas. Cubra dois eixos:
   - **Spec (contrato):** comportamentos observaveis, invariantes, casos de borda e caminhos de falha pedidos.
   - **Standards (risco):** padroes do repositorio, regressoes, arquitetura, seguranca e manutencao.
3. Se um requisito decisivo estiver ambiguo, faca perguntas curtas ao usuario antes de disparar o painel.
4. Crie a pasta de artefatos da execucao com `node {{SCRIPTS_DIR}}/artifacts.mts new council --repo <caminho absoluto do checkout>` e salve as evidencias da rodada em `<run>/r1/evidence/` (por exemplo `diff.patch` materializado do escopo e prints capturados pela fonte de validacao de UI de `verification`). Nao grave evidencias fora de `evidence/`.

## 3. Painel paralelo

1. Monte o briefing da rodada seguindo [briefing.md](references/briefing.md), com escopo, criterios `C1..Cn`, decisoes do usuario e caminhos absolutos dos arquivos e evidencias em `<run>/r<n>/evidence/` (sem presumir acesso a shell ou `git`).
2. Resolva e execute o painel conforme [execution.md](references/execution.md) e a secao da harness ao fim desta skill.
3. Rode todos os revisores da rodada em paralelo, em modo somente leitura, sem ler pareceres irmaos e sem herdar o historico da implementacao.
4. Se algum revisor falhar ou estiver indisponivel, **relate** a falha com o motivo exato e continue com os pareceres validos sem substituir a harness silenciosamente. Se nenhum revisor concluir, **pare** e **escale** o bloqueio ao usuario.

## 4. Verificacao pratica e consolidacao

1. Para cada achado `FAIL` ou risco apontado pelo painel, comprove-o na pratica no checkout antes de relata-lo como falha confirmada (rode o comando de reproducao ou teste, inspecione o arquivo e linha citados ou confira o print/estado real).
2. Classifique todos os achados em quatro grupos:
   - **Consenso:** apontados por 2 ou mais revisores e comprovados.
   - **Exclusivos comprovados:** apontados por 1 revisor e confirmados na pratica (pontos cegos capturados pela diversidade do painel).
   - **Divergencias:** revisores discordam ou o achado exige decisao de produto/arquitetura; apresente as evidencias de cada lado para o usuario.
   - **Descartados:** falsos positivos ou afirmacoes sem comprovacao (registre a contagem e o motivo curto).
3. Sem **Corrigir localmente** de `send`, siga para o passo 6.

## 5. Rodadas de correcao

**Atencao:** esta etapa edita o repositorio e exige **Corrigir localmente** de `send`, concedida por pedido de correcao ou autorizacao explicita. Sem ela, **encerre** no passo 6 sem editar arquivos.

1. Corrija os achados comprovados (`FAIL` / `blocker` / `should`), validando cada correcao com `verification`. Achado que exige decisao de produto ou desenho vai para o usuario antes da edicao.
2. Crie nova pasta de rodada (`r2/`, `r3/`), salve o diff do delta e evidencias atualizadas em `<run>/r<n>/evidence/` e dispare o mesmo painel sobre o delta e os criterios que estavam `FAIL` ou `UNVERIFIED`.
3. **Encerre** quando todos os criterios estiverem `PASS` com evidencia e nao houver achado comprovado bloqueante aberto.
4. Limite de 3 rodadas. Se atingir o limite ou surgir divergencia bloqueante sem decisao, **pare** e **escale** ao usuario com as evidencias.

## 6. Encerrar

Apresente o resultado com `visual-plan`:
- Configuracao efetiva do painel: modo, rota usada, harnesses, modelos e esforco conforme `modelVerification` e `effortVerification` de cada `runtime.json`, e eventuais ausencias ou valores nao confirmados.
- Tabela de criterios (`C1..Cn`) com veredito final (`PASS`, `FAIL`, `UNVERIFIED`) e evidencia.
- Achados agrupados (consenso, exclusivos comprovados, divergencias e contagem de descartados).
- Proximo passo claro.
