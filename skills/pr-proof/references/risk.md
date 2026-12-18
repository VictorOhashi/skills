# Risco de merge

O risco mede o estrago se a mudanca estiver errada: o que quebra, para quem e como voltar. Prova pendente fica na secao Prova e decisao sem confirmacao fica em **Precisa de voce**; nenhuma das duas sobe o nivel.

O nivel e o do criterio mais alto atingido. Criterio que nao pode ser verificado conta como atingido. Sinal de caminho do `signals.md` e heuristica: confirme cada um no diff antes de usa-lo.

| Nivel | Label | Criterios (basta um) |
| --- | --- | --- |
| Alto | `risco:alto` | Autenticacao, permissoes, pagamento ou dado pessoal de usuario alterado. |
| | | Migracao sem volta testada, ou que apaga ou reescreve dados. |
| | | Contrato publico alterado de forma incompativel: API externa, evento, schema compartilhado ou SDK. |
| | | CI, deploy ou infraestrutura alterados. |
| | | Dependencia com versao major nova. |
| | | Area declarada sensivel nas instrucoes do repositorio. |
| Medio | `risco:medio` | Contrato interno ou componente compartilhado com consumidores fora do diff; diga quantos. |
| | | Mais trabalho num caminho de producao: query, chamada externa ou de LLM, cache ou fila novos, ou medida do Impacto pior que a base. |
| | | Configuracao, flag ou variavel de ambiente nova ou alterada. |
| | | Migracao com volta testada. |
| | | Dependencia nova, ou versao minor nova. |
| | | Merge que depende de ordem de deploy, de migracao ou de outro PR. |
| | | Risco aceito na revisao de `review-loop` sem correcao. |
| Baixo | `risco:baixo` | Nenhum criterio acima. |

## Secao Risco

- Baixo: sem secao no corpo; so a label.
- Medio: alerta `> [!WARNING]`. Alto: alerta `> [!CAUTION]`.
- O alerta tem uma linha por item, nesta ordem:

  ```markdown
  > [!WARNING]
  > **Risco medio:** <o que quebra> para <quem>, se <condicao>.
  > Notar: <sinal observavel depois do merge: log, metrica, tela ou erro>.
  > Reverter: <passo>, ou "revert simples".
  ```

- Escreva o efeito para quem usa ou opera, nao o criterio da tabela: "pedidos com mais de 8 dias de comprovantes esperam na fila do legado", nao "contrato interno com consumidores".
- Com mais de um criterio atingido, escreva o efeito do mais alto e cite os outros numa linha `Tambem:`.
