# TokenSight · coleta no navegador e IA local

> **Estado em 6/12/2026:** este coletor Playwright independente usa seletores antigos do ChatGPT e não foi validado na interface atual. O receptor foi testado localmente com serviço simulado, mas não foi implantado no notebook. Para o addon atual, consulte `../addon/LEIA-ME.md`.

O script abre uma janela própria do Chrome ou Edge no Windows. Depois que você entra no ChatGPT, ele acompanha as mensagens que você envia nessa janela. Os eventos são escritos primeiro no disco local e, com o modo SSH ativado, são enviados ao notebook. O receptor grava no SQLite e aciona o llama.cpp pela rede privada do Nivus.

## Testar só a coleta

Extraia o ZIP. Abra o PowerShell na pasta extraída e execute:

~~~powershell
.\coletar.cmd
~~~

Para usar o Edge, execute `.\coletar.cmd --browser msedge`. O script requer Node.js 22 ou superior e o navegador escolhido já instalado. Na primeira execução, o npm instala o Playwright via lockfile. Se necessário, entre no ChatGPT na janela que o script abriu. Esse perfil fica separado do perfil que você usa normalmente. Feche a janela de coleta ou pressione Ctrl+C para terminar.

## Ativar o notebook e o túnel SSH

O arquivo `compose.yml` cria um receptor independente e utiliza o endpoint interno do llama.cpp em `http://llama-cpp:9931/v1/chat/completions`. Confira se o serviço, o alias e a porta estão ativos no notebook antes de enviar dados do navegador. A configuração do modelo depende do ID que o llama.cpp instalado anuncia.

1. Acesse o notebook por SSH uma vez. Confirme a chave do host e verifique que a autenticação por chave funciona sem prompt, pois o coletor usa `BatchMode=yes`.
2. Copie `receptor.py` e `compose.yml` para uma pasta como `~/tokensight` no notebook. Nesse diretório, crie a chave uma única vez, com `umask 077` e `openssl rand -hex 32 > tokensight.key`. Guarde a mesma chave para o Windows.
3. Na mesma pasta, crie `.env` com o nome real da rede e o ID real do modelo. O comando `docker network ls --filter label=com.docker.compose.network=web_private --format '{{.Name}}'` ajuda a localizar a rede usada pelo Nivus.

~~~dotenv
NIVUS_PRIVATE_NETWORK=nivus-edge_web_private
TOKENSIGHT_MODEL=substitua-pelo-id-do-modelo
~~~

4. Inicie o receptor no notebook com `docker compose up -d`. O receptor publica a porta 8765 somente no loopback do notebook. O volume `tokensight_data` preserva o SQLite quando o contêiner reinicia.
5. No PowerShell do Windows, substitua o destino SSH pelo seu e execute:

~~~powershell
$env:TOKENSIGHT_KEY = (ssh usuario@notebook 'cat ~/tokensight/tokensight.key').Trim()
.\coletar.cmd --ssh usuario@notebook
~~~

Esse comando abre o navegador e mantém o túnel SSH. O túnel leva a conexão HTTP do coletor à porta local do notebook. O receptor conversa diretamente com o llama.cpp na rede privada. Para supervisão, use SSH em outro terminal.

~~~bash
cd ~/tokensight
docker compose logs -f receptor
docker compose exec receptor python -B /app/receptor.py --database /data/tokensight.sqlite3 --status
~~~

O status informa a hora do último evento recebido e a quantidade de trabalhos pendentes, em processamento, em nova tentativa e concluídos.

## Dados e medição do tempo

Cada execução escreve em `runtime/sessions/<id>/`. O arquivo `eventos.jsonl` registra início, batimentos de 15 segundos, turnos e encerramento. `sessao.json` resume início e fim UTC, preparação no Windows, tempo total até o fechamento do navegador, tempo após a abertura da janela de coleta e quantos turnos terminaram. A confirmação de entrega final pode ocorrer depois dessa medição. Se o processo for encerrado à força, o último batimento é o último tempo confirmado e o resumo final pode faltar.

Os turnos registram tipo, estado, motivo do fechamento, tempo até a primeira saída visível, duração, bytes da pergunta e da resposta, até oito mensagens de contexto medidas em bytes e o rótulo de modelo quando o DOM o oferece. Os identificadores salvos são gerados pelo coletor. Texto, URL da conversa e IDs originais do ChatGPT ficam fora dos arquivos. O perfil separado mantém os dados de login do navegador localmente.

Os números provenientes do navegador descrevem texto visível. Os campos de tokens de API ficam vazios. Os tempos de turno são aproximações da interface devido à leitura periódica e à espera de estabilização. A primeira versão foi desenvolvida para a interface do ChatGPT. Se a página mudar os seletores, a coleta pode perder turnos ou deixar de sinalizar conclusão.

## Como a recuperação funciona

- **Notebook ou túnel indisponível.** O coletor continua gravando o diário local. Ele tenta reconectar o SSH a cada 10 segundos e reenvia os eventos pendentes. Ao reiniciar o script, lê os diários anteriores. O receptor confirma cada evento só depois de gravá-lo e deduplica pelo `event_id`.
- **Modelo indisponível ou resposta inválida.** O trabalho fica em `retry` no SQLite, com intervalo crescente de 4 segundos a 5 minutos. A chegada de um novo evento acorda a fila. Se o processo morrer durante uma análise, a reserva de 90 segundos expira e a fila pode retomá-la. O Compose reabre o receptor após falha.
- **Coletor interrompido por erro recuperável.** O script do Windows reabre o navegador com espera crescente, entre 5 e 60 segundos. Fechar normalmente a janela ou usar Ctrl+C encerra a sessão.

Dentro do SQLite, `events` guarda os metadados recebidos, `jobs` guarda a fila e os estados e `analyses` guarda os resultados da IA separadamente. O modelo recebe medidas dos turnos encerrados e dos resumos de sessão e devolve uma etiqueta `brief`, `moderate`, `extended` ou `inconclusive`. As previsões de tokens do TokenSight são uma etapa distinta dessa classificação inicial.
