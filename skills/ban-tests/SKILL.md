---
name: ban-tests
description: Aponta e retira testes que nao protegem uma regra do produto e acelera ou estabiliza testes lentos e instaveis (flaky), em um diff ou conjunto de arquivos, por um revisor critico independente. Use quando o pedido for limpar testes duplicados, de tooling interno ou que repetem a implementacao, ou investigar testes lentos ou que falham de forma intermitente.
---

# Testes de regras do produto

Um revisor independente aponta cada teste do escopo que nao protege uma regra do produto, que e lento ou que e instavel. Prevalece o julgamento dele: confira o relatorio e rejeite so os casos listados no passo 3. Retire e consolide primeiro, depois acelere e estabilize o que ficou; a falta de cobertura vira pendencia resolvida depois.

**Atencao:** sem **Corrigir localmente** de `send`, entregue o relatorio sem aplicar nada e pergunte uma vez se deve aplicar.

**Atencao:** sem comando isolado declarado pelo repositorio, nao rode repetidamente teste que usa infraestrutura local compartilhada, como banco, container, fila ou seed. Relate o arquivo como nao medido.

## Escopo

Use os arquivos ou o diff indicados. Sem indicacao, use o diff da branch contra a base do PR ou a branch padrao, incluindo a arvore de trabalho e os arquivos novos.

## Teste que vale manter

So fica o teste que nomeia uma regra do produto e uma regressao que ele detecta. Na duvida, o teste e achado.

- Testes com entradas parecidas ficam quando falham por motivos diferentes.
- O resultado esperado vem de um exemplo conhecido ou do contrato, nao de repetir o calculo da implementacao.
- Comando entregue ao usuario tem contrato testavel. Script exclusivo do desenvolvimento nao precisa de teste permanente.
- O teste falha so quando a regra quebra: sem depender de relogio real, ordem, estado de outro teste, rede externa ou aleatorio sem seed.
- O teste custa o tempo da regra que protege: sem espera fixa, setup repetido sem necessidade ou fixture maior que o caso.

## Procedimento

1. **Medir.** Monte o comando do repositorio que roda so os arquivos de teste do escopo com relatorio JUnit XML em `{junit}`. Rode o script desta skill e guarde a saida como linha de base:

   ```bash
   node <pasta da skill>/scripts/test-health.mts <repositorio> --runs 3 --budget 10m -- <comando com {junit}>
   ```

   O script roda o comando ate `--runs` vezes dentro de `--budget` e lista os testes que alternam entre pass e fail, os que falham em todos os runs e os mais lentos pela mediana. O comando tambem pode gravar o relatorio no caminho de `$TEST_HEALTH_JUNIT`.
   - Se o pedido citar teste lento ou instavel, use `--runs 10 --budget 30m`.
   - Desligue retry e cache de resultado no comando, como `--retry=0` ou `-count=1`. Se nao der, relate o escopo como nao medido.
   - Se o framework so gera JUnit com dependencia que o repositorio nao tem, nao instale: relate o escopo como nao medido e siga sem a linha de base.
2. Inicie o revisor pela secao da harness. Entregue o escopo, a linha de base, os arquivos nao medidos, o Teste que vale manter e os [Criterios do revisor](#criterios-do-revisor), sem reescreve-los.
3. Confira o relatorio contra o codigo e a linha de base. Rejeite:
   - achado fora do escopo;
   - arquivo ou teste errado;
   - **remover** ou **consolidar** sem o teste que continua detectando cada regressao, quando ha regra do produto envolvida;
   - **remover** de teste que falha por defeito legitimo do produto;
   - **acelerar** ou **estabilizar** sem a causa citada no codigo, ou que muda a regressao que o teste detecta;
   - **acelerar** ou **estabilizar** por retry, timeout maior, `skip` ou exclusao do teste da suite.
   Os demais achados ficam aceitos. Teste rejeitado por defeito legitimo do produto vira **Pendencia** de corrigir o produto.
4. Se rejeitar um achado por arquivo ou teste errado, por cobertura nao demonstrada ou por causa nao citada, rode o revisor mais uma vez so sobre esse achado, nomeando a falha. Se a segunda rodada tambem falhar, relate o achado como aberto. Achado fora do escopo so exige descartar.
5. **Remover e consolidar.** Aplique os achados aceitos e rode a suite afetada. Reverta a mudanca que introduzir falha nova na suite e relate o achado como aberto.
6. **Acelerar e estabilizar.** Em commit separado, aplique os achados aceitos e rode de novo o comando do passo 1 com os mesmos parametros. Reverta o **acelerar** cuja mediana nao caiu e o **estabilizar** cujo teste ainda alterna. Relate o **estabilizar** de teste que nao alternou na linha de base como causa corrigida, nao reproduzida. Em arquivo nao medido, rode a suite afetada uma vez, reverta se falhar e relate o achado como aplicado sem medicao.
7. **Pendencias.** Em commit separado, resolva cada pendencia aceita dentro do escopo. Na pendencia de teste que alterna, rode de novo o comando do passo 1 e relate a alternancia antes e depois. Relate a pendencia fora do escopo e proponha uma issue.
8. Relate os achados aceitos, os rejeitados com o motivo, as rodadas extras, os testes removidos e consolidados, a mediana e a alternancia antes e depois de cada teste acelerado, estabilizado ou corrigido por pendencia de teste que alterna, os arquivos nao medidos, as pendencias resolvidas e as abertas.

**Nota:** N runs sem alternancia nao provam que o teste e estavel. Relate "nao alternou em N runs".

## Criterios do revisor

Para cada teste questionado, de o arquivo, o nome do teste, a regra do produto e a regressao que ele detecta, ou diga que nao ha. Para regressao sem teste, de o arquivo de produto e a regra. Classifique-o:

- **Remover:** nenhuma regra do produto envolvida, ou outro teste detecta as mesmas regressoes. Cite esse teste.
- **Consolidar:** testes que falham pelo mesmo motivo. Diga qual continua detectando cada regressao.
- **Acelerar:** teste que fica e e lento pela linha de base ou pelo codigo. Cite a causa e a menor correcao que mantem a regressao detectada.
  - Causas: espera fixa, relogio real, setup ou fixture caros repetidos por teste, rede ou servico real fora da regra testada.
  - Correcoes: relogio controlado, esperar pela condicao, setup por arquivo, fixture minima, duble so na fronteira externa.
- **Estabilizar:** teste que fica e alterna na linha de base, ou cujo codigo depende de condicao fora do teste. Cite a causa e a menor correcao.
  - Causas: relogio real, timezone ou locale, espera fixa, dependencia de ordem ou de estado de outro teste, promise sem espera, aleatorio sem seed, rede externa, porta ou arquivo compartilhado.
  - Correcoes: relogio e timezone fixos, esperar pela condicao, estado isolado por teste, seed fixa, duble so na fronteira externa.
- **Manter:** cite a regra e a regressao.
- **Pendencia:** a mudanca e de codigo, com arquivo e menor correcao.
  - Teste que falha por defeito legitimo do produto, incluindo falha em todos os runs ou alternancia, quando a causa citada esta no codigo do produto: corrigir o produto; o teste fica.
  - Assercao que repete o calculo da implementacao: derivar o esperado de exemplo ou contrato.
  - Regressao de produto sem teste no escopo: escrever o menor teste que a detecte, de preferencia de integracao pela entrada real.

- Compare testes sob a mesma falha antes de propor consolidacao.
- Retry, `skip`, exclusao da suite e timeout maior sem causa citada escondem a causa: aponte o teste que ja usa um deles como **Estabilizar**.
- Nao troque teste de integracao por duble que simula a propria regra para acelerar.
- Nao proponha mudanca fora do escopo nem sem evidencia.
