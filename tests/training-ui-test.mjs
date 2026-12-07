import assert from 'node:assert/strict';
import {cp,mkdtemp} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright';

const dir=await mkdtemp(join(import.meta.dirname,'training-ui-'));
const addon=join(dir,'extension');
await cp(resolve(import.meta.dirname,'../addon'),addon,{recursive:true});
const ctx=await chromium.launchPersistentContext(join(dir,'profile'),{
    channel:'chromium',headless:true,args:['--disable-extensions-except='+addon,'--load-extension='+addon],
});
try {
    const worker=ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
    const page=await ctx.newPage();
    await page.goto(worker.url().replace('worker.js','training.html'));
    await page.getByRole('button',{name:'Treinar com dados locais'}).click();
    await page.getByRole('status').first().getByText(/0 turno/).waitFor();
    assert.equal(await page.getByRole('button',{name:'Estimar'}).isVisible(),false);
    const events=Array.from({length:10},(_,i)=>({
        event:'turn_finished',status:'completed',usage_source:'visible_text_bytes',kind:'prompt',channel:'web',
        session_id:'session-'+Math.floor(i/5),turn_id:'turn-'+i,provider:'synthetic',model:'fixture',
        input_bytes:50,output_bytes:i<5?100+i:102,finished_at:new Date((i+1)*1000).toISOString(),
    }));
    await page.locator('#files').setInputFiles({name:'fixture.jsonl',mimeType:'application/x-ndjson',
        buffer:Buffer.from(events.map(JSON.stringify).join('\n'))});
    await page.getByRole('button',{name:'Treinar com dados locais'}).click();
    await page.getByText(/10 turno\(s\) elegível/).waitFor();
    await page.getByLabel('Tamanho da pergunta em bytes').fill('50');
    await page.getByRole('button',{name:'Estimar',exact:true}).click();
    await page.getByText(/102 bytes, faixa de 100 a 103 bytes/).waitFor({timeout:5000});
    await page.reload();
    await page.getByText(/10 turno\(s\) elegível/).waitFor();
    await page.locator('#files').setInputFiles(resolve(import.meta.dirname,
        '../offline/tools/fixtures/tokensight_synthetic.jsonl'));
    await page.getByRole('button',{name:'Treinar com dados locais'}).click();
    const summary = await page.getByText(/registro\(s\) elegível/).innerText({timeout:5000});
    assert.match(summary,/Inclui \d+ exemplo\(s\) sintético/);
    await page.getByLabel('Tamanho da pergunta em bytes').fill('180');
    await page.getByLabel('Limite solicitado de tokens de saída').fill('256');
    await page.getByRole('button',{name:'Estimar',exact:true}).click();
    await page.getByText(/tokens, faixa de/).waitFor({timeout:5000});
    await page.getByLabel('Dados do preditor').selectOption('visible_output_bytes');
    assert.equal(await page.getByLabel('Limite solicitado de tokens de saída').isVisible(),false);
    console.log('Chromium: importação, treino e estimativa em bytes e tokens, com séries separadas.');
    console.log(summary);
}finally{await ctx.close();}
