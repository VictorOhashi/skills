# Fontes da lista

Como montar a lista de issues de uma rodada antes de iniciar `issue-autopilot`. A fonte decide quais issues entram; a skill trabalha so a lista recebida.

**Atencao:** a fonte so le o GitHub e as threads. Ela nao atribui, nao rotula e nao comenta.

| Fonte | Quem usa | Lista |
| --- | --- | --- |
| Busca | Tarefa agendada ou usuario na conversa, com um filtro do GitHub | Issues sem responsavel do filtro, mais as orfas da rodada |
| Leftovers | Tarefa agendada que pega o que ficou parado | Issues do usuario no filtro, sem thread ativa em nenhuma maquina |
| Manual | Usuario na conversa | As referencias que o usuario enviou, sem filtro; so esta fonte roda `inspect` com `--picked` |
| Lista pre-filtrada | Tarefa agendada com script de lista | A lista que o script imprime, ja filtrada por Busca ou Leftovers; a Busca do script pode trazer `--assigned` |

## Busca

1. Crie uma pasta nova no diretorio temporario da harness.
2. Rode:

   ```bash
   node <pasta da skill>/scripts/github-source.mts collect <pasta> --repo <owner/repo> --query "<filtro>"
   ```

3. A lista fica em `<pasta>/list.txt`. Se a saida disser `truncated`, relate no fim da rodada que a busca passou do `--limit`.

   Saida 2 (o filtro cita label que o repositorio nao tem, como depois de um rename): nao corrija nem adivinhe o filtro. Encerre sem iniciar a rodada, com "filtro com label inexistente" e os nomes da saida, para o usuario corrigir o prompt da agenda.

O script acrescenta o repositorio e `no:assignee` ao filtro e exclui as labels da rodada. Ele tambem traz as orfas: issues atribuidas ao usuario, com `autopilot:assumida` e sem `autopilot:bloqueada`. Com `--no-orphans`, a lista fica sem as orfas. Com `--assigned`, ela traz tambem as issues atribuidas so ao usuario e sem as labels da rodada; passe-o so quando quem chama tira da lista as que tem trabalho em andamento, como um script de lista. Issue com outro responsavel fica de fora, mesmo junto com o usuario.

## Leftovers

1. Rode a Busca com `--mine`. A lista traz as issues do filtro atribuidas so ao usuario, sem `autopilot:bloqueada`, e as criadas por ele sem responsavel.
2. Tire da lista as issues citadas por uma thread ativa em qualquer maquina, pela secao da harness. Sem secao, nao use esta fonte: encerre com "fonte leftovers sem inventario de threads".
3. Lista vazia depois do filtro: encerre com "nada parado", sem iniciar a rodada.

## Lista pre-filtrada

Quando o prompt da tarefa agendada mandar rodar um script que imprime a lista, rode-o no lugar da coleta:

- Saida 0: a primeira linha traz o caminho da lista. Use-a.
- Saida 1: lista vazia. Encerre com "nada a fazer", sem iniciar a rodada.
- Saida 2: sem lista. Encerre relatando o erro impresso.

Antes de comecar, tire as issues citadas por threads ativas nas outras maquinas, pela secao da harness; o script so conhece as threads da maquina atual. No relatorio, inclua as linhas `aviso:` que o script imprimir.

## Prompt da tarefa agendada

O prompt nomeia a fonte, ou o script de lista, e traz os itens de Entrada e permissoes do `SKILL.md`:

```text
Monte a lista de issues pela fonte <Busca | Leftovers> de `issue-autopilot` (references/sources.md), com --repo <owner/repo> e o filtro: <filtro>.
Depois rode a skill `issue-autopilot` com essa lista no repositorio <owner/repo>, checkout <caminho absoluto>.
<concessoes, autorizacao e limites, pela tabela de Entrada e permissoes>
```

Com script de lista, a primeira linha vira:

```text
Rode `<script>` e rode a skill `issue-autopilot` com a lista que ele imprimir (fonte Lista pre-filtrada), no repositorio <owner/repo>, checkout <caminho absoluto>.
```
