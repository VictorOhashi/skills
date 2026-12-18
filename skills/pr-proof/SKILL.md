---
name: pr-proof
description: 'Prova um PR no head atual (checklist dos criterios de aceite, teste que falha na base e passa no head, video ou prints, impacto medido em backend) e classifica o risco de merge pelo estrago possivel, nas secoes do corpo de pr-format e na label risco. Use em todo PR, pelo passo Enviar de send, ou quando pedirem prova, evidencia de backend, medida de impacto ou risco de merge de um PR.'
---

# Prova e risco do PR

As secoes Prova, Impacto, Risco e Reproducao do corpo do PR e a label `risco:*` respondem a duas perguntas do revisor: o que comprova que a mudanca funciona e o que quebra se ela estiver errada. O corpo vale para um head; um push novo o deixa desatualizado e a prova roda de novo.

**Proibido:** declarar prova que nao rodou no head avaliado, inventar resultado e rebaixar o risco sem que o criterio deixe de valer.

**Proibido:** produzir prova em staging, producao, banco compartilhado ou com dado real de usuario. Registros usam dados sinteticos, sem segredos.

## 1. Delimitar

1. Identifique a branch base do PR e o SHA completo do head, e rode `git fetch` da base. Trabalhe num checkout nesse head, com a arvore limpa. Se o checkout estiver em outro commit, pare e relate. Passe `--base origin/<branch base>` em todo comando do script: a branch padrao do remote pode nao ser a base.
2. Levante os sinais do diff numa pasta nova no diretorio temporario da harness:

   ```bash
   node <pasta da skill>/scripts/pr-proof.mts signals <checkout> <pasta> --base origin/<branch base>
   ```

3. Leia o `signals.md` e o diff. Classifique a mudanca pelos tipos de [references/proof.md](references/proof.md); uma mudanca pode ter mais de um tipo.
4. Liste os criterios de aceite: os da issue ou da ficha; sem eles, o que a frase **Muda** do corpo promete.
5. Leia as instrucoes do repositorio. Areas sensiveis declaradas nelas entram nos criterios de risco.

## 2. Provar

1. Para cada tipo, produza a prova de [references/proof.md](references/proof.md), proporcional a mudanca. Reaproveite a evidencia de `verification` que cobre o head avaliado.
2. Em mudanca de comportamento com teste, rode a prova de falha na base:

   ```bash
   node <pasta da skill>/scripts/pr-proof.mts red-green <checkout> <pasta> --base origin/<branch base> --keep <teste>... -- <comando do teste>
   ```

   `--keep` recebe os caminhos, relativos a raiz do repositorio, que ficam no head: os testes da mudanca e o que eles exigem. O script roda o comando no head, troca o resto do diff pela base, roda de novo e devolve a arvore ao head.

   - `proved`: confira no `tail` do `red` que a falha e a assercao do teste, nao erro de import, ambiente ou build. Se for, a prova vale.
   - `no-red`: o teste nao detecta a mudanca. Com **Corrigir localmente** de `send`, ajuste o teste, faca o commit e rode de novo; sem ela, declare a lacuna.
   - `red-error`: a fase red estourou o tempo ou morreu por sinal. Nao vale como prova; investigue o `tail` e rode de novo uma vez.
   - `green-failed`: o teste falha no head. Pare e relate.
3. Em head novo do mesmo PR, refaca as provas cujo alvo o delta tocou. As demais continuam valendo.
4. Prova que nao pode rodar fica pendente, com o motivo.

## 3. Classificar o risco

Aplique [references/risk.md](references/risk.md). O nivel e o do criterio mais alto atingido; criterio que nao pode ser verificado conta como atingido. Se o nivel pedir video que o passo 2 nao capturou, volte ao passo 2.

## 4. Publicar

**Atencao:** publicar o corpo e a label exige **Publicar** de `send` ou autorizacao explicita. Sem ela, relate as secoes e o nivel sem publicar.

1. Escreva as secoes Prova, Impacto, Risco e Reproducao no arquivo do corpo de `pr-format`, pelas regras de [references/proof.md](references/proof.md) e [references/risk.md](references/risk.md).
2. Carimbe o head no corpo:

   ```bash
   node <pasta da skill>/scripts/pr-proof.mts stamp <arquivo do corpo> --head <sha>
   ```

   O script poe o carimbo na primeira linha, troca um carimbo anterior e tira o bloco antigo de `issue-proof`.
3. Publique o corpo pela Publicacao de `pr-format`.
4. Ponha a label do nivel:

   ```bash
   node <pasta da skill>/scripts/pr-proof.mts label <owner/repo#numero> --head <sha> --risk <low|medium|high>
   ```

   O script cria a label que faltar e troca uma label de risco antiga. Ele espera ate 3 min o GitHub mostrar o head recem-publicado: rode-o com timeout de shell de pelo menos 4 min. Saida 2: o PR esta em outro head; volte ao passo 1 nesse head.
5. Confira com `node <pasta da skill>/scripts/pr-proof.mts status <owner/repo#numero>`: o estado deve ser `current`.

## Saida

Relate o nivel de risco, cada criterio com o resultado da prova, as provas pendentes e o head avaliado. Depois de cada push no PR, o `status` passa a `stale` e a prova roda de novo.

## Falhas

- **Saida 1 do script:** leia o erro. No `red-green`, se a mensagem disser que a arvore nao voltou ao head, pare: nao faca commit, confira `git status` e restaure o head antes de qualquer outro passo. Se disser que um arquivo apagado pelo PR ainda existe no disco, ele e copia local do usuario: nao o apague; relate. Nos demais casos, corrija e rode de novo uma vez; se repetir, relate.
