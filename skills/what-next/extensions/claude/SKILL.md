## Claude Code

- Use como pasta do script uma subpasta nova do scratchpad da sessao.
- Dentro do T3 Code, inventarie e retome threads por [threads.md](references/threads.md). Fora dele, siga o fallback do nucleo.
- **Subagentes (passo 4):** acione todos na mesma mensagem, com a ferramenta `Agent`, `subagent_type: general-purpose` e `run_in_background: false`.
- **Quadro (passo 5):** publique o quadro como Artifact de titulo `What's next`, pela ferramenta de Artifact da sessao. Antes, procure o Artifact desse titulo e atualize-o, para manter o link entre rodadas. Sem ferramenta de Artifact, siga o fallback do nucleo.
- **Cartoes anteriores (passo 4.2):** grave os cartoes da rodada no Artifact, num bloco `<script type="application/json" id="what-next-cards">` com a lista de cartoes, escrevendo cada `<` do JSON como `\u003c`. Na rodada seguinte, leia esse bloco e reaproveite o cartao cujo `activityAt` e igual ao do item na coleta nova.
- **Rascunho e envio no Slack (passos 4.5 e 6):** com o conector do Slack, ache a pessoa por `slack_search_users` e crie o rascunho com `slack_send_message_draft`, usando o id da pessoa como canal; esse id e o `draft` do cartao. Se a busca devolver mais de uma pessoa, nao crie o rascunho e diga no cartao quem pode ser. Com `attached_draft_exists`, grave o `draft` mesmo assim e diga no cartao que o rascunho existente pode ter outro texto. Cartao sem `draft`: envie o texto aprovado com `slack_send_message` no mesmo canal.
