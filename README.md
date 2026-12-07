# TokenSight

Protótipo experimental para medir turnos visíveis em serviços de IA e estimar o tamanho da resposta antes do envio. **Desenvolvimento pausado em 6 de dezembro de 2026.** Este repositório preserva o código e a revisão; não representa uma implantação no Nivus nem uma previsão validada em dados reais.

## Componentes

| Pasta | Conteúdo | Estado |
| --- | --- | --- |
| `addon/` | Extensão Chrome/Edge v0.3.2: coleta de metadados, fila local, treino e previsão ao lado do campo de mensagem | Protótipo testado no ChatGPT e em páginas sintéticas |
| `collector/` | Receptor SQLite, fila para IA local e coletor Playwright independente | Receptor testado com simulação; coletor Playwright usa seletores antigos |
| `offline/` | Linha de base de tokens de API, dados sintéticos e testes | Reproduzível offline |
| `api-batch/` | Lote sintético para a API Responses oficial | Somente planejamento e teste simulado; nenhuma chamada real desta entrega |
| `docs/` | Árvore, revisão e proposta histórica de integração ao Nivus | Integração não realizada |

## Uso do addon

Carregue a pasta `addon/` em `chrome://extensions` pelo modo de desenvolvedor. No popup, autorize os serviços desejados e ative a coleta automática. **Opções do addon** contém o tempo decorrido, a fila, a exportação JSONL e o treino. A previsão ao lado do chat usa **bytes de texto visível** e exige pelo menos cinco turnos concluídos da mesma série. Abaixo desse mínimo, mostra a quantidade de amostras que faltam.

O addon não salva texto de perguntas ou respostas nem URLs das conversas nos eventos. O envio ao notebook é opcional, usa um túnel SSH e um receptor local. Tokens reportados por APIs ficam em séries separadas das medidas do navegador. Consulte [o guia do addon](addon/LEIA-ME.md), [o receptor](collector/LEIA-ME.md) e [a revisão](docs/REVISAO.md) antes de executar.

Para encerrar a coleta, use **Pausar coleta automática** no popup. A desativação da extensão em `chrome://extensions` interrompe também o código carregado no navegador. As exportações reais, bancos de dados, perfis, chaves e logs não fazem parte deste repositório.

## Verificação

```powershell
cd offline
python -B -m unittest discover -s tools -p test_tokensight_baseline.py -v
cd ..
npm ci
npx playwright install chromium
npm test
python -B tests/bridge-test.py
```

Os testes de navegador usam páginas sintéticas. Não enviam perguntas a serviços comerciais. O teste da ponte usa um servidor local simulado e um banco temporário. O receptor real, o túnel SSH e o llama.cpp no notebook ainda precisam de validação no ambiente de destino.

O código está público para inspeção. Nenhuma licença de reutilização foi definida nesta versão.
