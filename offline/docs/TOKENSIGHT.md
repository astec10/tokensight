# TokenSight offline

Protótipo que estima a contagem de tokens de saída antes de uma chamada. Executa localmente com Python 3.11 e a biblioteca padrão. O conjunto entregue é sintético e inclui apenas metadados. Os identificadores de provedor e modelo são fictícios.

## Executar

Na raiz do protótipo:

~~~powershell
python -B -m unittest discover -s tools -p "test_tokensight_baseline.py" -v
python -B tools/tokensight_baseline.py tools/fixtures/tokensight_synthetic.jsonl --cutoff 2026-11-08
~~~

Para estimar uma solicitação, salve o exemplo abaixo como `entrada.json` e use a opção `--predict`.

~~~json
{
  "provider": "synthetic-provider",
  "protocol": "synthetic-api",
  "model": "synthetic-model-1",
  "usage_semantics": "generated",
  "input_bytes": 180,
  "max_output_tokens": 256
}
~~~

~~~powershell
python -B tools/tokensight_baseline.py tools/fixtures/tokensight_synthetic.jsonl --cutoff 2026-11-08 --predict entrada.json
~~~

## Contrato

- `provider`, `protocol`, `model` e `usage_semantics` identificam séries comparáveis. Por exemplo, total gerado e texto visível são métricas distintas.
- `input_bytes` é o tamanho em bytes UTF-8 da entrada disponível antes da chamada. As faixas são 0–255, 256–1.023 e 1.024 bytes ou mais. `max_output_tokens` é o limite solicitado e precisa ser um inteiro positivo.
- O preditor requer pelo menos cinco observações elegíveis. Começa pelo mesmo modelo, protocolo, provedor, semântica, limite e faixa de tamanho. Se o recorte for pequeno, usa o histórico da mesma série agregada. Se faltar histórico nessa série, retorna `insufficient_data`.
- Uma previsão inclui mediana, quantis empíricos P10 e P90 por ordem de posição, número de amostras, recorte e versão. A faixa não representa uma probabilidade calibrada. O limite de saída entra como característica do pedido. A saída do preditor é informativa e o piloto deve verificar a semântica do limite para cada protocolo.

Cada linha histórica também inclui `request_id`, `family`, `date` em ISO, `status`, `usage_source`, `output_tokens` e `limit_reached`. Os registros sintéticos simulam `provider_reported`, `visible_text_estimate` e `missing`. Apenas sucessos com contagem inteira não negativa reportada pelo provedor e sem indicação de truncamento entram na métrica. Casos que atingiram o limite são contados separadamente. Limite desconhecido, falha, cancelamento e contagem ausente ou aproximada são excluídos. A avaliação rejeita identificadores duplicados e famílias que atravessem o corte cronológico.

## Resultado reproduzido com a base sintética

O corte separou 84 registros de treino e 42 de avaliação. Cinco registros da avaliação foram excluídos, incluindo um que atingiu o limite. Entre os 37 elegíveis, 36 receberam previsão e um modelo sem histórico retornou `insufficient_data`.

| Estimador | Erro absoluto médio | Viés (estimado menos observado) | Cobertura observada | Largura média |
| --- | ---: | ---: | ---: | ---: |
| Mediana histórica por modelo | 58,64 tokens | −4,83 tokens | 77,78% | 179 tokens |
| Mediana por modelo, limite e faixa de entrada | 11,17 tokens | −5,17 tokens | 61,11% | 21,17 tokens |

As métricas acima usam o mesmo grupo de 36 previsões. O relatório JSON também inclui o detalhamento por modelo e por recorte. Como os dados simulam uma relação entre tamanho de entrada e saída, a redução de erro valida o cálculo neste cenário. A cobertura menor mostra por que medir somente o erro da mediana é insuficiente. O piloto com chamadas observadas do Nivus é a etapa que poderá medir precisão e calibrar intervalos para uso real.
