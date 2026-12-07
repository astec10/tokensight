# Revisão de encerramento

Data: 6 de dezembro de 2026. Estado: **projeto pausado, protótipo publicado para revisão**.

## Resultado verificado

- A linha de base offline passou em cinco testes de separação temporal, isolamento de séries, descarte de dados inválidos e previsão determinística.
- O addon passou em testes locais de captura no DOM atual simulado do ChatGPT, exibição da previsão, fila persistente, envio local, pausa automática e importação de dados sintéticos e de API. A recuperação após invalidação do contexto da extensão também passou.
- O receptor passou em um teste local de reenvio, deduplicação, erro HTTP, reinício e análise gravada separadamente no SQLite.
- A revisão dos arquivos publicados não encontrou chaves de acesso ou registros de conversas. Dados reais e perfis de navegador foram excluídos da publicação.

## Limites conhecidos

1. Ainda não há turnos reais suficientes da mesma série para medir a qualidade da previsão em bytes. Um painel visível e um teste com dados sintéticos não validam precisão em uso real.
2. O tempo da sessão é tempo decorrido entre abertura e encerramento, não tempo de atividade do usuário. Uma sessão longa pode conter poucos ou nenhum turno.
3. Os adaptadores de Claude, Gemini, Copilot, Perplexity, Grok e DeepSeek passaram em páginas sintéticas; as interfaces autenticadas desses serviços não foram validadas.
4. O coletor Playwright independente em `collector/` ainda usa seletores antigos do ChatGPT. Use o addon para os testes já cobertos; atualizar esse coletor exigiria nova validação.
5. A ligação SSH, o receptor no notebook e a chamada ao llama.cpp não foram verificados no ambiente real. A integração à API do Nivus descrita na proposta permanece pendente.

## Decisão

Preservar o código e os resultados reproduzíveis, manter a coleta parada e não afirmar que existe um preditor treinado ou implantado em produção. Qualquer retomada deve começar pela validação dos adaptadores nas interfaces reais e por um conjunto de avaliação com sessões independentes.
