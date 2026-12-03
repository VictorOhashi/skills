---
name: council
description: Painel paralelo de revisores independentes (com suporte a multiplas harnesses e modelos) que valida um trabalho por criterios verificaveis de aceite e evidencias reproduziveis, sem notas subjetivas. Tarefa propria; use somente quando o usuario invocar a skill ou pedir explicitamente um conselho ou revisao multi-modelo. Mencionar ou editar a skill nao a ativa.
---

# Conselho

Valide uma entrega, plano, arquitetura ou mudanca com um painel paralelo de revisores independentes, usando criterios verificaveis de aceite (`PASS`, `FAIL` ou `UNVERIFIED`) e comprovacao pratica de cada achado.

**Proibido:** salvar configuracao do conselho dentro do repositorio revisado; deixar um revisor editar arquivos, commitar ou publicar; usar notas numericas; substituir silenciosamente uma harness ou modelo indisponivel; aceitar achado de revisor sem evidencia verificada.

## Ativacao e permissoes

O conselho roda somente quando o usuario o pede explicitamente. Por padrao, o conselho apenas avalia, comprova achados na pratica e relata o resultado, preservando os limites de edicao e publicacao do perfil. Corrigir e reavaliar em rodadas ocorre somente quando o usuario pede correcao ou concede autorizacao explicita.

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
2. Defina uma lista objetiva de **criterios verificaveis** (`C1`, `C2`...), cobrindo dois eixos:
   - **Spec (contrato):** comportamentos observaveis, invariantes, casos de borda e caminhos de falha pedidos.
   - **Standards (risco):** padroes do repositorio, regressoes, arquitetura, seguranca e manutencao.
3. Se um requisito decisivo estiver ambiguo, faca perguntas curtas ao usuario antes de disparar o painel.
4. Crie a pasta de artefatos da execucao com `node {{SCRIPTS_DIR}}/artifacts.mts new council --repo <caminho absoluto do checkout>` e salve as evidencias da rodada em `<run>/r1/evidence/` (por exemplo `diff.patch` materializado do escopo e prints capturados pela fonte de validacao de UI de `verification`). Nunca grave evidencias fora de `evidence/`, para que revisores paralelos nao leiam pareceres irmaos.

## 3. Painel paralelo

1. Monte o briefing da rodada seguindo [briefing.md](references/briefing.md), com escopo, criterios `C1..Cn`, decisoes do usuario e caminhos absolutos dos arquivos e evidencias em `<run>/r<n>/evidence/` (sem presumir que o revisor tenha acesso a shell ou `git`).
2. Resolva e execute o painel de revisores conforme [execution.md](references/execution.md) e a secao da harness ao fim desta skill.
3. Todos os revisores da rodada rodam em paralelo, em modo somente leitura, sem ler pareceres uns dos outros e sem herdar o historico da implementacao.
4. Se algum revisor falhar ou estiver indisponivel, registre a falha com o motivo exato e continue com os pareceres validos sem substituir a harness silenciosamente. Se nenhum revisor concluir, **pare** e **escale** o bloqueio ao usuario.

## 4. Verificacao pratica e consolidacao

**Atencao:** nunca repasse achado especulativo como falha confirmada.

1. Para cada achado `FAIL` ou risco apontado pelo painel, comprove-o na pratica no checkout (rode o comando de reproducao ou teste, inspecione o arquivo e linha citados ou confira o print/estado real).
2. Classifique todos os achados em quatro grupos:
   - **Consenso:** apontados por 2 ou mais revisores e comprovados.
   - **Exclusivos comprovados:** apontados por 1 revisor e confirmados na pratica (pontos cegos capturados pela diversidade do painel).
   - **Divergencias:** revisores discordam ou o achado exige decisao de produto/arquitetura; apresente as evidencias de cada lado para o usuario.
   - **Descartados:** falsos positivos ou afirmacoes sem comprovacao (registre a contagem e o motivo curto).
3. Se o usuario pediu apenas avaliacao (padrao), siga para **Encerrar**.

## 5. Rodadas de correcao (somente quando pedido)

1. Corrija os achados comprovados (`FAIL` / `blocker` / `should`), validando cada correcao com `verification`. Achado que exige decisao de produto ou desenho vai para o usuario antes da edicao.
2. Crie nova pasta de rodada (`r2/`, `r3/`), salve o diff do delta e evidencias atualizadas em `<run>/r<n>/evidence/` e dispare o mesmo painel sobre o delta e os criterios que estavam `FAIL` ou `UNVERIFIED`.
3. **Encerre** quando todos os criterios estiverem `PASS` com evidencia e nao houver achado comprovado bloqueante aberto.
4. Limite de 3 rodadas. Se atingir o limite ou surgir divergencia bloqueante sem decisao, **pare** e **escale** ao usuario com as evidencias.

## 6. Encerrar

Apresente o resultado com `visual-plan`:
- Configuracao efetiva do painel (modo, rota usada, harnesses, modelos e esforco confirmados, e eventuais ausencias).
- Tabela de criterios (`C1..Cn`) com veredito final (`PASS`, `FAIL`, `UNVERIFIED`) e evidencia.
- Achados agrupados (consenso, exclusivos comprovados, divergencias e contagem de descartados).
- Proximo passo claro.
