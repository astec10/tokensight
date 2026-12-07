import assert from 'node:assert/strict';
import {cp, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {chromium} from 'playwright';

const root = import.meta.dirname;
const sandbox = await mkdtemp(join(root, 'auto-'));
const addon = join(sandbox, 'extension');
await cp(resolve(root, '../addon'), addon, {recursive:true});
const manifestPath = join(addon, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
manifest.host_permissions = manifest.optional_host_permissions;
delete manifest.optional_host_permissions;
await writeFile(manifestPath, JSON.stringify(manifest));
const ctx = await chromium.launchPersistentContext(join(sandbox, 'profile'), {
    channel: 'chromium', headless:true,
    args: ['--disable-extensions-except='+addon,'--load-extension='+addon],
});
const fixtures = [
    ['https://chatgpt.com', 'chatgpt', '<div contenteditable="true" data-composer-markdown></div>',
     '<div data-accepted-prompt-id="user-id"><div data-user-message-bubble data-user-message-has-prompt>olá</div></div>',
     '<section data-talvt-turn-state="complete"><div data-chatgpt-assistant-response data-final-response><div data-response-body="answer-id">resposta</div></div></section>'],
    ['https://claude.ai','claude','<div class="ProseMirror" contenteditable="true"></div>',
     '<div data-testid="user-message">olá</div>',
     '<div data-is-streaming="false"><div class="font-claude-message">resposta</div></div>'],
    ['https://gemini.google.com','gemini','<rich-textarea><div contenteditable="true"></div></rich-textarea>',
     '<user-query><div class="query-text">olá</div></user-query>',
     '<model-response><message-content>resposta</message-content><message-actions><button aria-label="Copy">Copiar</button></message-actions></model-response>'],
    ['https://copilot.com','copilot','<textarea id="userInput"></textarea>',
     '<div data-content="user-message">olá</div>',
     '<article><div data-content="ai-message">resposta</div><button aria-label="Copy">Copiar</button></article>'],
    ['https://www.perplexity.ai','perplexity','<textarea id="ask-input"></textarea>',
     '<div data-testid="query-text">olá</div>',
     '<div data-testid="answer"><div data-testid="answer-text">resposta</div><button aria-label="Copy">Copiar</button></div>'],
    ['https://grok.com','grok','<textarea></textarea>',
     '<div class="message-bubble user">olá</div>',
     '<article><div class="message-bubble assistant">resposta</div><button aria-label="Copy">Copiar</button></article>'],
    ['https://chat.deepseek.com','deepseek','<textarea id="chat-input"></textarea>',
     '<div class="ds-chat-message-user">olá</div>',
     '<article><div class="ds-chat-message-assistant"><div class="ds-markdown">resposta</div></div><button aria-label="Copy">Copiar</button></article>'],
];
async function until(check, label) {
    for (let n=0;n<70;n++) {
        if (await check()) return;
        await new Promise(resolve => setTimeout(resolve, 120));
    }
    throw Error('Falhou: '+label);
}
try {
    let worker=ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
    const invoke=(message)=>worker.evaluate(message => control(message),message);
    const snapshot=()=>worker.evaluate(()=>state());
    for (const [origin,provider,composer,user,reply] of fixtures) {
        const markup=`<main><div id="thread"></div><form data-chatgpt-composer>${composer}<button type="submit" aria-label="Send" data-testid="send-button">Enviar</button></form></main>
            <script>document.querySelector('form').onsubmit=event=>{event.preventDefault();document.querySelector('#thread').innerHTML=${JSON.stringify(user+reply)};};</script>`;
        await ctx.route(origin+'/**', route=>route.fulfill({contentType:'text/html; charset=utf-8',body:markup}));
    }
    await ctx.route('https://example.com/**', route=>route.fulfill({body:'<main><textarea></textarea></main>', contentType:'text/html'}));
    const opened=await ctx.newPage();
    await opened.goto(fixtures[0][0]);
    assert.equal(Object.keys((await snapshot()).sessions).length,0);
    await invoke({type:'automatic',enabled:true});
    await until(async()=>Object.keys((await snapshot()).sessions).length===1,'aba existente');
    const unrelated=await ctx.newPage();
    await unrelated.goto('https://example.com');
    const pages=[opened];
    for (const [origin] of fixtures.slice(1)) {
        const page=await ctx.newPage();
        await page.goto(origin+'/');
        pages.push(page);
    }
    await until(async()=>Object.keys((await snapshot()).sessions).length===fixtures.length,'sete abas automáticas');
    for(const page of pages) await page.getByRole('button',{name:'Send'}).click();
    await until(async()=>Object.values((await snapshot()).sessions).every(session=>session.turns.completed===1),'sete turnos concluídos');
    const captured=await snapshot();
    const finished=captured.queue.map(row=>row.data).filter(row=>row.event==='turn_finished');
    assert.deepEqual(finished.map(row=>row.provider).sort(),fixtures.map(row=>row[1]).sort());
    assert(finished.every(row=>row.input_bytes===4&&row.output_bytes>=8));
    assert.equal(new Set(finished.map(row=>row.tab_id)).size,fixtures.length);
    if (process.env.TOKENSIGHT_TEST_RELOAD) {
        const ids = new Set(Object.values(captured.sessions).map(session=>session.id));
        const errors = [];
        for (const page of pages) page.on('pageerror', error => errors.push(error.message));
        const workerUrl = worker.url();
        await worker.evaluate(()=>{setTimeout(()=>chrome.runtime.reload(),100);});
        const probe = await ctx.newPage();
        await probe.goto(workerUrl.replace('worker.js','training.html')).catch(()=>{});
        let last;
        await until(async()=>{
            worker = ctx.serviceWorkers().find(current=>current.url() === workerUrl) ?? worker;
            const data = await snapshot().catch(error=>({error:error.message}));
            const sessions = Object.values(data?.sessions ?? {});
            last = {sessions:sessions.length, status:data?.error ?? null, finished:data?.queue?.filter(row=>row.data.event==='session_finished').length};
            return sessions.length === 7 && sessions.every(session=>!ids.has(session.id));
        },'retomada nas mesmas abas após recarregar').catch(error=>{console.log(last);throw error;});
        const resumed = await snapshot();
        assert.equal(resumed.queue.filter(row=>row.data.event==='session_finished').length,7);
        assert.equal(resumed.queue.filter(row=>row.data.event==='turn_finished').length,7);
        assert.equal(errors.length,0);
        console.log('Recarga real da extensão: sessões anteriores encerradas, fila preservada e coleta retomada em sete abas abertas.');
    }
    await invoke({type:'automatic',enabled:false});
    await until(async()=>Object.keys((await snapshot()).sessions).length===0,'pausa encerra todas as coletas');
    await opened.reload();
    assert.equal(Object.keys((await snapshot()).sessions).length,0);
    const final=await snapshot();
    assert.equal(final.queue.filter(row=>row.data.event==='session_finished').length,process.env.TOKENSIGHT_TEST_RELOAD ? 14 : 7);
    await writeFile(join(root,'automatic-events.json'),JSON.stringify(final.queue.map(row=>row.data)));
    console.log('Coleta automática: aba existente, seis novas, exclusão de site alheio, sete turnos, identificação do provedor e pausa.');
}finally{
    await ctx.close();
}
