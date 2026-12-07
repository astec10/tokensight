# TokenSight para Chrome e Edge

## Instalar

1. Extraia o ZIP. Abra `chrome://extensions` ou `edge://extensions`.
2. Ative o **Modo do desenvolvedor**, clique em **Carregar sem compactação** e escolha a pasta **TokenSight-addon**, que contém `manifest.json`.
3. No ícone do **TokenSight**, clique em **Ativar coleta automática** e autorize os sites de IA na caixa do Chrome. As abas já abertas e as novas começam a registrar quando o campo de mensagem aparece. O indicador **REC** mostra as abas em coleta.
4. Abra **Opções do addon** para ver o tempo da sessão, os turnos concluídos e a fila. **Baixar JSONL** fica em **Opções do addon**. **Pausar coleta automática** encerra as sessões automáticas. **Iniciar nesta aba** continua disponível para coleta manual.

O modo automático tem adaptadores para ChatGPT, Claude, Gemini, Microsoft Copilot, Perplexity, Grok e DeepSeek. Cada aba tem uma sessão própria. O histórico anterior à ativação fica fora da coleta. Fechar ou recarregar encerra a sessão anterior, e o modo automático inicia uma nova ao encontrar o campo de mensagem.

Com a coleta ativa, **TokenSight · Previsão de resposta** aparece junto ao campo de mensagem. Ao digitar, a previsão usa amostras do navegador da mesma série e mostra a estimativa em bytes e a faixa histórica. Se houver menos de cinco amostras, a faixa é substituída pelo contador de exemplos disponíveis. O painel pode usar a fila local ou um modelo web salvo na tela de treino. Dados de tokens da API e exemplos sintéticos continuam disponíveis na tela de treino.

O coletor mede bytes de texto visível, rótulo do modelo quando disponível, tempo até a primeira resposta visível e duração. Os arquivos e o receptor recebem metadados. As mensagens e os endereços das conversas ficam fora dos registros.

Você pode usar **Baixar JSONL** para exportar eventos que ainda estão na fila, inclusive os rejeitados. Eventos confirmados pelo receptor saem da fila do navegador e permanecem no SQLite do notebook.

Em **Opções do addon → Treinar preditor**, use a fila atual ou importe arquivos JSONL. A tela aceita exportações do addon, registros do lote da API e a base `tokensight_synthetic.jsonl`. A base sintética abre na visualização de tokens. O addon elimina duplicatas, exclui respostas incompletas e exige cinco exemplos da mesma série antes de habilitar uma estimativa. Os quantis são empíricos. A avaliação reserva grupos cronologicamente mais recentes e informa erro absoluto médio e cobertura observada. Quando há dados suficientes, o addon guarda localmente o modelo agregado e permite baixar o JSON.

O seletor **Dados do preditor** alterna entre bytes do navegador e tokens de saída. As séries de tokens distinguem provedor, modelo, protocolo, semântica de uso e origem sintética. O limite de saída informado é usado para refinar a estimativa quando o recorte tem amostras suficientes.

## Enviar para a IA do notebook

Use o **receptor TokenSight atualizado** na porta local 8765, com acesso ao llama.cpp. O receptor anterior aceita os registros do ChatGPT. Atualize o `receptor.py` do notebook para aceitar também os demais serviços. Confirme antes que o destino SSH é reconhecido e que o acesso por chave funciona. Depois, na pasta do addon, execute no PowerShell:

~~~powershell
.\tunel.ps1 -Destino usuario@notebook
~~~

Mantenha o terminal aberto. O script refaz o túnel se a conexão cair. No popup, abra **Enviar ao notebook**, informe a chave do receptor, clique em **Ativar envio** e autorize o endereço local solicitado. O addon guarda essa chave no armazenamento local da extensão para poder retomar o envio depois de reiniciar o navegador. Use **Desativar envio** para removê-la. Os eventos que já estavam na fila também são enviados ao ativar a conexão.

Se o túnel ou o receptor ficar indisponível, os eventos ficam na fila persistente do navegador. O addon verifica a entrega periodicamente e também aceita **Tentar agora**. O receptor deduplica pelo ID do evento, grava os dados antes de confirmar o recebimento e entrega os trabalhos pendentes à IA local, com as análises em tabela separada.

## Validação

O ChatGPT foi validado em uma sessão autenticada no Chrome. A abertura e a captura automáticas nos sete serviços, a pausa e a entrega local foram validadas em Chromium com páginas sintéticas. Os seis adaptadores adicionais ainda precisam de validação nas interfaces reais. O túnel real e o processamento no notebook também precisam de validação.
