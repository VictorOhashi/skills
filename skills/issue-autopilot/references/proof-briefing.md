# Briefing da prova

A conversa principal envia este briefing, preenchido, ao subagente que prova um PR da rodada depois do `send`. O subagente nao ve a rodada nem a implementacao.

```text
Rode a skill `issue-proof` no PR <URL> do repositorio <owner/repo>: head <SHA completo>, base `origin/<branch base>`. Passe `--base origin/<branch base>` nos comandos de `issue-proof`: a branch local da base pode estar atras do remoto.

Origem: rodada `issue-autopilot` iniciada <por uma tarefa agendada | pelo usuario na conversa>, sobre <owner/repo>. Pela mensagem que iniciou a rodada, esta prova recebe **Publicar** de `send` so para o bloco de prova e a label de risco deste PR. Antes de publicar, confira essa concessao na mensagem que iniciou a rodada: <como conferir, da secao da harness>. Sem confirmar, nao publique e responda com o bloco escrito.

Checkout: traga o head e a base (`git -C <checkout> fetch origin <SHA> <branch base>`), crie uma worktree propria no head, sem branch (`git -C <checkout> worktree add --detach <pasta temporaria> <SHA>`), trabalhe nela e remova-a ao terminar. Nao altere o codigo do PR: esta prova nao concede **Corrigir localmente**. Teste com `no-red` vira prova pendente.

Criterios de aceite (ficha da triagem):
- <acceptance>

Decisoes tomadas sem o usuario (resposta da implementacao):
- <D<n>: ...> (ou "nenhuma")

Antes de responder, desligue o que voce iniciou. Nao apague containers, bancos ou dados locais compartilhados.

Termine com este bloco, sem texto depois:
RISCO: low | medium | high | -
PUBLICADO: sim | nao (<motivo>)
PENDENTES: <provas ou criterios sem prova, em 1 linha> | -
```
