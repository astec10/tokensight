# [AI task] TokenSight — validar um preditor local de tokens para o Nivus

> **Proposta histórica, sem implantação:** este texto foi preparado para discussão no Nivus e não corresponde ao estado atual de `main`. O addon experimental avançou de forma independente. Leia `REVISAO.md` e `ARVORE.md` para o estado de encerramento.

### Objective

Construir um protótipo offline que estime tokens de saída antes de uma chamada e documentar o encaixe no executor de inferência do Nivus. O primeiro marco deve produzir uma linha de base reproduzível, com um relatório que mostre onde ela erra. A qualidade em dados reais será medida em um piloto separado.

Na `main` inspecionada em 30/11/2026 (`a5ae8f9`), `POST /api/ai/executor/complete` já exige JWT administrativo e retorna `request_id` e `usage.input_tokens/output_tokens`. O executor grava essas contagens em `ai_execution_requests`, junto com provedor, modelo, estado e horário. A tabela atual não guarda o limite de saída solicitado nem as características disponíveis antes da chamada. Ela pode fornecer totais históricos por modelo, mas não permite reconstruir esses atributos retroativamente. [Rota administrativa](https://github.com/astec10/nivus-edge-node/blob/a5ae8f96102349152f139d6fd857135a13a54344/backend/api/routers/ai_executor.py) · [Executor e resposta de uso](https://github.com/astec10/nivus-edge-node/blob/a5ae8f96102349152f139d6fd857135a13a54344/backend/services/ai_executor.py#L844-L875) · [Esquema SQLite](https://github.com/astec10/nivus-edge-node/blob/a5ae8f96102349152f139d6fd857135a13a54344/backend/database.py#L184-L210)

### Acceptance criteria

- Implementar um preditor determinístico em Python, executável offline com a biblioteca padrão, e documentar o comando que reproduz a avaliação. A entrada usa somente características disponíveis antes da inferência, como identificador do provedor e modelo, protocolo, faixa de tamanho da entrada e limite de saída. A saída inclui mediana estimada, faixa empírica por quantis, tamanho da amostra e versão da linha de base.
- Usar um conjunto sintético versionado e rotulado como sintético. Separar treino e avaliação cronologicamente e manter variações da mesma família de exemplos no mesmo conjunto. Nenhum alvo da avaliação entra na construção da linha de base. Comparar com a mediana histórica por provedor, protocolo e modelo. Reportar erro absoluto médio em tokens, desvio médio com sinal, cobertura observada e largura média da faixa, com contagem de amostras por recorte.
- Documentar um mínimo de amostras por recorte. Quando o mínimo for atingido, retornar a mediana e os quantis empíricos do recorte. Abaixo dele, recuar para o histórico do mesmo provedor, protocolo e modelo ou retornar `insufficient_data` se esse histórico também for insuficiente. Identificar o recorte usado. Nenhuma probabilidade de confiança é inferida dos quantis sem calibração.
- Distinguir uso reportado pelo provedor, aproximação baseada em texto visível e dado ausente. Na avaliação da métrica de API, excluir amostras ausentes, falhas e cancelamentos. Reportar saídas que atingem o limite separadamente ou identificá-las como censuradas, conforme a informação disponível. Não misturar alvos com semânticas diferentes de raciocínio, cache ou ferramentas. [Uso nas interações Gemini](https://aistudio.google.com/docs/tokens) · [Referência do OpenAI Chat](https://developers.openai.com/api/reference/resources/chat) · [Referência do Claude Messages](https://platform.claude.com/docs/en/api/messages/create)
- Adicionar testes para recorte vazio ou pequeno, amostras sem uso reportado, separação de treino e avaliação, previsão reproduzível e isolamento entre modelos. Incluir no guia um exemplo sintético e os resultados efetivamente obtidos, com a limitação de que esses dados validam o protocolo de avaliação e os cálculos.
- Manter esta entrega em ferramentas offline, testes, dados sintéticos e documentação. Critérios de integração, operação no notebook e testes com tráfego real ficam no roteiro abaixo.

### Allowed paths

tools/tokensight_baseline.py
tools/test_tokensight_baseline.py
tools/fixtures/tokensight_synthetic.jsonl
docs/TOKENSIGHT.md
tools/build_ai_context.py
knowledge/index/records.jsonl
knowledge/index/terms.json

Adicionar `docs/TOKENSIGHT.md` à lista de fontes do indexador e executar `python3 tools/build_ai_context.py`. Revisar o diff gerado junto ao guia. O indexador e seus arquivos gerados também estão no escopo da issue #137. Coordenar esses arquivos em sequência, com base na `main` atual antes de abrir o PR.

### Module

backend API

### Risk

low

### Data classification

synthetic test data only

### Maximum runtime in minutes

10

### External model budget

no model call — intake only

### Human owner

@astec10 (proposto para revisão)

### Review gate

- [ ] I understand that a human must review the PR and approve any production merge/deploy.

### Roteiro de integração após a avaliação offline

| Etapa | Entrega | Validação para avançar |
| --- | --- | --- |
| 1. Linha de base offline | Mediana e faixa por quantis, com amostra sintética versionada | Comando reproduzível e relatório de erros, cobertura e casos sem dados |
| 2. Piloto na API do Nivus | `POST /api/ai/tokens/predict` administrativo com opt-in de coleta. Persistência aditiva de metadados mínimos da previsão, por `request_id`. A contagem observada vem do resultado do servidor | SQLite descartável e provedor simulado. Exercitar 401/403, isolamento por usuário, IDs duplicados ou de terceiros, falta de uso, ausência de conteúdo nos logs e expiração dos registros |
| 3. Classificação local opcional | Comparar o mesmo preditor com e sem uma categoria fechada gerada pelo Qwen por meio de um perfil local validado do Nivus | Comparar erro, cobertura e latência na mesma amostra. Medir CPU e memória no notebook. Se o classificador falhar, usar a linha de base. Acompanhar a disponibilidade do perfil local na issue #137 |
| 4. Extensão Chrome | Exibir a previsão com ação explícita do usuário. Medições baseadas apenas no texto visível recebem a indicação de estimativa | Validar permissões por origem, credencial de escopo próprio e funcionamento sem captura silenciosa. A previsão e o histórico identificam o canal de origem |

No piloto, o cliente gera um UUID para vincular a previsão à chamada existente de `/complete`. O servidor associa o resultado somente quando titular, provedor, modelo e identificador correspondem. O limite de saída e os atributos devem corresponder ao pedido executado. Cada requisição produz no máximo uma observação, inclusive em caso de repetição. Previsões sem execução expiram. Começar com retenção de 30 dias para amostras do piloto, sujeita a revisão antes da implementação. Manter texto de prompts e respostas apenas em memória durante a solicitação. A estimativa é informativa e fica fora do cálculo de reserva e quota do executor.

O piloto começa com o perfil já configurado e validado que o operador selecionar. O Qwen fica opcional até que sua contribuição possa ser medida. O ramo de trabalho do chat ianivus e a presença do runtime no notebook não são pré-requisitos da etapa offline. [Issue #137](https://github.com/astec10/nivus-edge-node/issues/137) · [Fluxo de intake e revisão](https://github.com/astec10/nivus-edge-node/blob/a5ae8f96102349152f139d6fd857135a13a54344/docs/AI_EXECUTOR_IMPLEMENTATION.md)

### Árvore de implementação

```text
TokenSight no Nivus
├── 1. Preditor offline
│   ├── 1.1 Definir o contrato de entrada e de saída
│   ├── 1.2 Criar a base sintética e separar treino de avaliação
│   ├── 1.3 Implementar mediana, faixa por quantis e retorno sem dados
│   └── 1.4 Rodar os testes e registrar erro, cobertura e largura da faixa
├── 2. Piloto no executor de inferência
│   ├── 2.1 Expor a previsão administrativa na API
│   ├── 2.2 Vincular previsão e uso por request_id
│   └── 2.3 Validar autorização, expiração e qualidade dos dados
├── 3. Qwen local opcional
│   └── 3.1 Medir o efeito da classificação sobre qualidade e latência
└── 4. Extensão Chrome
    └── 4.1 Exibir previsão e identificar o que foi contado pelo navegador
```

Os itens 1.1 e 1.2 definem as entradas de 1.3. O item 1.4 fecha a primeira entrega e fornece a referência para o piloto. Depois do piloto, o Qwen e a extensão podem avançar de forma independente. A extensão depende do contrato da API, e a adoção do Qwen depende do resultado da comparação.

### Fluxo proposto

```mermaid
flowchart LR
    A["Cliente administrativo"] --> P["Previsão local antes da chamada"]
    P --> M["Metadados da previsão e request_id"]
    A --> E["Executor de inferência existente"]
    E --> U["SQLite: uso reportado pelo provedor"]
    M --> C["Comparação de previsão e uso"]
    U --> C
    C --> B["Avaliação e ajuste da linha de base"]
    Q["Qwen local na etapa 3"] -. "categoria opcional" .-> P
    X["Extensão Chrome na etapa 4"] -. "consulta à API" .-> P
```
