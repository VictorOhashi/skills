# Resposta da triagem

Modelo da resposta do passo 5. A resposta cabe numa tela: so entra o que pede acao do usuario. O resto fica no quadro completo.

## Modelo

```markdown
# What's next · <dd/mm> · <n> decisoes · <n> acoes suas

## Decida
**D1 · [owner/repo#numero](URL) <titulo curto>** <"⚠ esquecido" quando for>
Trava: <cause do cartao>
- ✅ **A:** <summary> → <acao pronta: "comento na issue", "rascunho no seu Slack para <nome>, envie por la" (cartao com `draft`), "tiro a label", "abro thread">
- **B:** <summary> → <acao>

<D2 a D5, no mesmo formato>

Na fila (proxima rodada): <links>

## So voce faz
- **Merge** (pronto para merge): <links>
- **Fechar como concluida:** <links>
- **Retomar** (sem thread): <links>, numa thread nova cada
- <outra acao do usuario>: <links>

## Sem acao sua
🤖 Agentes: <n> · ⏰ Agenda: <n> (<condicao mais proxima>) · 👥 Outras pessoas: <n> (<nome>: <n>)

Quadro completo: <link ou "abaixo">

Responda `ok` para aplicar tudo que esta recomendado, ou por item: `D1 ok, D2 B, merge nao, adiar D3 ate 22/12`.
```

## Regras

- Cada decisao tem no maximo 4 linhas. Detalhe, evidencia e o que nao foi conferido ficam no quadro.
- O texto pronto de comentario ou mensagem fica no quadro, ligado a decisao. Na resposta, a acao diz so o tipo e o destino.
- Omita a secao ou a linha que ficar vazia. Sem decisoes, o titulo diz "nada a decidir".
- "So voce faz" agrupa por acao, uma linha por tipo, com os links na mesma linha.
- "Sem acao sua" e uma linha so, com contagens. Os itens ficam no quadro.
- `ok` aprova as opcoes recomendadas de todas as decisoes e as linhas de "So voce faz" que a rodada executa (fechar e retomar). Rascunho no Slack e merge ficam com o usuario: o merge segue o **Proibido** do `SKILL.md`.

## Quadro completo

Um quadro de andamento de `visual-plan`, agrupado por quem age, nesta ordem: voce, outras pessoas, agente, agenda. Uma linha por item: item, status, marca de esquecido, threads com maquina e link (ou "sem thread"), uma linha do estado e a proposta.

Abaixo do quadro, um bloco por decisao com o cartao inteiro: problema, causa, quem destrava e como foi achado, as opcoes com o texto pronto e o que nao foi conferido.
