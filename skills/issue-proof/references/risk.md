# Risco de merge

O nivel e o do criterio mais alto atingido. Criterio que nao pode ser verificado conta como atingido. Sinal de caminho do `signals.md` e heuristica: confirme cada um no diff antes de usa-lo como motivo.

| Nivel | Label | Criterios (basta um) |
| --- | --- | --- |
| Alto | `autopilot:risco-alto` | Autenticacao, permissoes, pagamento ou dado pessoal de usuario alterado. |
| | | Migracao sem volta testada, ou que apaga ou reescreve dados. |
| | | Contrato publico alterado de forma incompativel: API externa, evento, schema compartilhado ou SDK. |
| | | Mudanca de comportamento sem prova executada no head (nem `proved`, nem registro reproduzivel). |
| | | CI, deploy ou infraestrutura alterados. |
| | | Dependencia com versao major nova. |
| | | Area declarada sensivel nas instrucoes do repositorio. |
| Medio | `autopilot:risco-medio` | Contrato interno com consumidores fora do diff; diga quantos. |
| | | Configuracao, flag ou variavel de ambiente nova ou alterada. |
| | | Migracao com volta testada. |
| | | Mais de 400 linhas ou 15 arquivos de producao (`productionLines`, `productionFiles`). |
| | | Prova so manual, ou alguma prova ou criterio de aceite pendente. |
| | | Decisao tomada sem o usuario que muda comportamento visivel. |
| | | Dependencia nova, ou versao minor nova. |
| Baixo | `autopilot:risco-baixo` | Nenhum criterio acima, e cada criterio de aceite tem prova executada no head. |

## Motivos e revisao

- Liste ate 3 motivos, do criterio mais alto para o mais baixo, cada um com o fato que o atinge: "migracao em `orders` com volta testada".
- Diga onde o revisor comeca: `arquivo:linha` e o porque, em uma frase.
- Para reduzir o nivel, diga a acao que remove o criterio, quando houver: "teste de integracao do endpoint `POST /orders`".
