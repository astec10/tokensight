# Lote de prompts do TokenSight

O arquivo `prompts.jsonl` contém 24 solicitações sintéticas de oito temas, com pedidos curtos, médios e longos. O script usa a API Responses da OpenAI por meio da biblioteca padrão do Python 3.11 ou posterior.

Para listar o plano sem realizar chamadas:

```powershell
python -B coletar_api.py --count 24
```

A execução real usa `OPENAI_API_KEY` no ambiente e o identificador de um modelo que sua conta possa acessar. O exemplo envia oito solicitações sequenciais com limite de 512 tokens de saída por chamada. Chamadas reais podem gerar cobrança na conta de API.

```powershell
python -B coletar_api.py --send --model SEU_MODELO --count 8 --max-output-tokens 512 --output uso-api.jsonl
```

O JSONL conserva o tema, o modelo, a duração e as contagens reportadas em `usage`. Os textos do prompt e da resposta ficam fora do arquivo. O lote marca respostas truncadas, pausa um segundo entre chamadas e para no primeiro erro de rede ou HTTP. O limite de saída controla tokens por requisição e o total financeiro depende das chamadas e do modelo.

Para estimar **bytes da resposta visível no navegador**, use **Opções do addon → Treinar preditor** com a fila local e as exportações do addon. O lote desta pasta gera exemplos de **tokens da API** para o preditor offline. Para medir generalização, gere grupos em datas distintas e use exemplos diferentes em treino e avaliação.

[Referência do endpoint Responses](https://developers.openai.com/api/reference/resources/responses/methods/create)
