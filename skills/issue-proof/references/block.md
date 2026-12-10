# Bloco do PR

O script envolve o bloco com os marcadores `issue-proof` e o SHA do head; escreva so o conteudo. O alerta segue o nivel: Baixo `> [!NOTE]`, Medio `> [!WARNING]`, Alto `> [!CAUTION]`.

```markdown
> [!WARNING]
> **Risco: Medio** · migracao em `orders` com volta testada · 23 consumidores de `OrderStatus`
> **Prova:** teste falha na base e passa no head · diff de respostas em 4 rotas
> **Revisar primeiro:** `src/orders/migrate.ts:40`, reescreve o status dos pedidos antigos
> **Para reduzir:** teste de integracao de `POST /orders`

<details>
<summary>Prova</summary>

| Criterio ou mudanca | Prova | Como rodou | Resultado |
| --- | --- | --- | --- |
| Pedido cancelado nao entra no total | Falha na base, passa no head | `pnpm test src/orders/total.test.ts`, com `src/orders/total.ts` da base | base: 1 falha (`expected 90, got 100`) · head: 12 de 12 |
| `GET /orders/:id` devolve `cancelledAt` | Requisicao na base e no head | servidor local, pedido sintetico | base: campo ausente · head: `"cancelledAt": "2026-12-01T10:00:00Z"` |
| Migracao | Up e down em banco local descartavel | `pnpm db:migrate` e `pnpm db:rollback` | 1.200 linhas atualizadas, volta sem diferenca no schema |

Pendente: prova de desempenho da listagem, sem massa de dados local.

</details>

<details>
<summary>Decisoes</summary>

- D1: status novo em vez de flag booleana, porque `OrderStatus` ja e a fonte de verdade; evidencia: 23 leituras de `status`; descartada: `isCancelled` (duplicaria o estado).

</details>
```

- A primeira linha do alerta traz o nivel e ate 3 motivos de [risk.md](risk.md).
- **Prova** resume cada tipo com o resultado; o detalhe fica na tabela.
- A secao Decisoes aparece so quando houve decisao tomada sem o usuario.
- Imagens e video entram na tabela pelo caminho local, conforme `pr-prints`.
