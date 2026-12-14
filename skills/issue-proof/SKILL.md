---
name: issue-proof
description: 'Monta a prova real de um PR (teste que falha na base e passa no head, registro de execucao, prints ou medida) e o risco de merge por criterios verificaveis, e publica os dois num bloco no topo do PR com a label risk. Use quando pedirem prova da entrega, evidencia de backend, medida do resultado ou risco de merge de um PR.'
---

# Prova e risco do PR

Um bloco no topo do PR responde a duas perguntas do revisor: o que comprova que a mudanca funciona e quanto custa errar no merge. O bloco vale para um head; um push novo o deixa desatualizado. A prova roda separada do `send`, sobre um PR ja publicado.

**Proibido:** declarar prova que nao rodou no head avaliado, inventar resultado e rebaixar o risco sem que o criterio deixe de valer.

**Proibido:** produzir prova em staging, producao, banco compartilhado ou com dado real de usuario. Registros usam dados sinteticos, sem segredos.

## 1. Delimitar

1. Identifique o PR (`owner/repo#numero`), a base e o SHA completo do head. Trabalhe num checkout nesse head, com a arvore limpa. Se o checkout estiver em outro commit, pare e relate.
2. Levante os sinais do diff numa pasta nova no diretorio temporario da harness:

   ```bash
   node <pasta da skill>/scripts/issue-proof.mts signals <checkout> <pasta> [--base <ref da base>]
   ```

3. Leia o `signals.md` e o diff. Classifique a mudanca pelos tipos de [references/proof.md](references/proof.md); uma mudanca pode ter mais de um tipo.
4. Leia as instrucoes do repositorio. Areas sensiveis declaradas nelas entram nos criterios de risco.

## 2. Provar

1. Para cada tipo, produza a prova de [references/proof.md](references/proof.md). Reaproveite a evidencia de `verification` que cobre o head avaliado.
2. Em mudanca de comportamento com teste, rode a prova de falha na base:

   ```bash
   node <pasta da skill>/scripts/issue-proof.mts red-green <checkout> <pasta> [--base <ref da base>] --keep <teste>... -- <comando do teste>
   ```

   `--keep` recebe os caminhos, relativos a raiz do repositorio, que ficam no head: os testes da mudanca e o que eles exigem. O script roda o comando no head, troca o resto do diff pela base, roda de novo e devolve a arvore ao head.

   - `proved`: confira no `tail` do `red` que a falha e a assercao do teste, nao erro de import, ambiente ou build. Se for, a prova vale.
   - `no-red`: o teste nao detecta a mudanca. Com **Corrigir localmente** de `send`, ajuste o teste e rode de novo; sem ela, declare a lacuna.
   - `red-error`: a fase red estourou o tempo ou morreu por sinal. Nao vale como prova; investigue o `tail` e rode de novo uma vez.
   - `green-failed`: o teste falha no head. Pare e relate.
3. Prova que nao pode rodar fica declarada como pendente, com o motivo.

## 3. Classificar o risco

Aplique [references/risk.md](references/risk.md): o nivel e o do criterio mais alto atingido, e criterio que nao pode ser verificado conta como atingido. Escolha ate 3 motivos e o primeiro ponto que o revisor deve olhar.

## 4. Publicar

**Atencao:** publicar o bloco e a label exige **Publicar** de `send` ou autorizacao explicita. Sem ela, relate o bloco sem publicar.

1. Escreva o bloco em `<pasta>/block.md`, pelo formato de [references/block.md](references/block.md), no idioma do corpo do PR.
2. Publique:

   ```bash
   node <pasta da skill>/scripts/issue-proof.mts publish <owner/repo#numero> <pasta>/block.md --head <sha> --risk <low|medium|high>
   ```

   O script poe o bloco no topo do corpo, troca um bloco anterior, preserva o resto e ajusta a label do nivel ([references/risk.md](references/risk.md)), trocando uma `risk:*` antiga. Saida 2: o head do PR mudou; volte ao passo 1 no head novo.
3. Com prints ou video no bloco, troque o passo 2 por `--body-out <arquivo>` e publique esse corpo com os anexos de `pr-prints`.
4. Confira o resultado com `node <pasta da skill>/scripts/issue-proof.mts status <owner/repo#numero>`: o estado deve ser `current`.

## Saida

Relate o nivel de risco com os motivos, cada prova com o resultado, as provas pendentes e o head avaliado. Depois de cada push no PR, o `status` passa a `stale` e a prova precisa rodar de novo.

## Falhas

- **Saida 1 do script:** leia o erro. No `red-green`, se a mensagem disser que a arvore nao voltou ao head, pare: nao faca commit, confira `git status` e restaure o head antes de qualquer outro passo. Se disser que um arquivo apagado pelo PR ainda existe no disco, ele e copia local do usuario: nao o apague; relate. Nos demais casos, corrija e rode de novo uma vez; se repetir, relate.
