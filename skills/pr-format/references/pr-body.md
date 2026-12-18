# Corpo do PR: template

Siga o idioma e template do repositorio; na ausencia de convencao local, use portugues com acentuacao. O leitor decide pela imagem e pela primeira frase: evidencia antes do texto, texto em bullets de uma linha. Meta: ~250 palavras visiveis fora de midia, tabelas e do bloco recolhido. O revisor le o diff; a descricao diz o que muda, por que, onde olhar e o que prova.

Na ausencia de template local, use os blocos nesta ordem. Omita o bloco que nao se aplica, sem escrever "nenhum".

```markdown
Closes #NNN                      <!-- ou "Parte de #NNN"; em stack: "Empilhado sobre #MMM (base `branch`)" -->

**Muda:** uma frase com o efeito para quem usa ou para quem mantem, sem nome de arquivo.

![Hotel, revisao, desktop: abrir o editor pelo Quarto 4](./hotel-revisao-quarto4-desktop.mp4)

| Antes | Depois |
| --- | --- |
| ![Checkout, desktop: antes](./checkout-desktop-antes.png) | ![Checkout, desktop: depois](./checkout-desktop-depois.png) |

### Precisa de você
- O editor abre rolado ate o quarto clicado, e o resumo abre no comeco. Recomendo manter: e o fluxo do desenho.

### Por quê
- 1 a 2 bullets: problema observavel.

### Como
- Ate 4 bullets de uma linha, efeito primeiro e identificador no fim (`Componente`).
- Decisao tecnica nao obvia: "X em vez de Y: motivo".
- Fora: o que ficou de fora de proposito, quando houver.

### Impacto
| Medida | Base | Head | Carga |
| --- | --- | --- | --- |
| Chamadas ao legado por pedido | 38 | 8 | 36 dias de comprovantes, sintetico |

> [!WARNING]
> **Risco medio:** o que quebra para quem, se a condicao acontecer.
> Notar: sinal depois do merge.
> Reverter: revert simples.

### Prova
- ✅ 🧪 Criterio de aceite: falha na base, passa no head
- ⏳ 🎬 Criterio pendente: motivo

<details>
<summary>Reprodução</summary>

- `comando exato`: resultado (ex.: `pnpm --filter <workspace> test`: 12 files, 140 tests).

</details>
```

## Donos das secoes

| Secao | Dono |
| --- | --- |
| Video e prints | `pr-prints` |
| Impacto, Risco, Prova e Reproducao | `pr-proof`, com as verificacoes de `verification` do head atual na Reproducao |
| As demais | esta skill |

## Evidencia

- Mudanca visual: midia de `pr-prints`, com o video acima da tabela Antes | Depois.
- Sem mudanca visual: troque a midia por uma linha "Sem mudanca visual: motivo". Em refactor estrutural, um diagrama `mermaid` de onde o codigo estava e para onde foi, quando poupar texto.
- Midia nova usa o **caminho local** do arquivo; `gh --attach` reescreve para a URL do anexo. Ao atualizar, nao reanexe arquivos ja publicados; a preservacao do corpo segue a Publicacao de `pr-format`.

## Precisa de você

- So decisao de produto que o usuario nao confirmou na conversa: muda o que quem usa ve ou faz, ou um contrato com outra equipe.
- Uma linha por decisao: o efeito para quem usa e a opcao recomendada, com o motivo. Decisao visual aponta o print ou video que a mostra.
- Ate 3 decisoes. Com mais, mantenha as 3 de maior efeito e mova as demais para Como.
- Decisao tecnica (camada, nome, biblioteca, formato interno) vai em Como, nunca aqui.

## Pendencia de revisao

Em rascunho pedido pelo usuario com `review-loop` **Escalado**, abra o corpo com `> [!IMPORTANT]` e uma linha por item pendente de decisao. Remova o bloco quando a decisao estiver aplicada. Achado de seguranca segue a regra de `review-loop`.

Nao use: narrativa de processo ou defesa antecipada; historico de heads anteriores; texto riscado registrando mudanca de rumo; footer de ferramenta ("Generated with..."); repetir o que ja esta no titulo, no commit, em outra secao ou no resumo do CodeRabbit; listas aninhadas em Por que e Como; tabela de gates ou contagem de suite que nao rodou.
