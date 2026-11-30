import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import puppeteer from 'puppeteer-core';
const port=4388,url=process.env.E2E_URL??`http://localhost:${port}/ayun-pad/`,sleep=ms=>new Promise(r=>setTimeout(r,ms));
const server=process.env.E2E_URL?{kill(){}}:spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--port',String(port),'--strictPort'],{stdio:'ignore'});let browser;
try{
 for(let i=0;i<60;i++){try{if((await fetch(url)).ok)break;}catch{}await sleep(200);}
 browser=await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});const page=await browser.newPage(),errors=[],failed=[];page.on('pageerror',e=>errors.push(e.message));page.on('requestfailed',r=>failed.push(r.url()));await page.setViewport({width:1440,height:1000});
 await page.goto(url,{waitUntil:'networkidle0'});await page.waitForSelector('.editor');await page.$eval('.addnote',e=>e.click());
 await page.evaluate(()=>{window.__ayunpad.doc().shapes.set('formula',{id:'formula',t:'text',a:{x:6,y:14},bw:88,z:1,c:'k',w:.2,text:' ',doc:{type:'doc',content:[{type:'line',content:[{type:'text',text:' '}]}]}});});await page.waitForSelector('.tbox[data-sid="formula"]');await page.click('.tbox[data-sid="formula"]',{clickCount:2});await page.$eval('.tbox[data-sid="formula"] .tb-edit',e=>e.focus());
 await page.click('[data-top-menu="insert"]');await page.$$eval('.panel.insert button',es=>es.find(e=>e.textContent==='수식 · 캡처 인식').click());await page.waitForSelector('math-field');await page.waitForFunction(()=>document.querySelector('math-field')?.shadowRoot.querySelector('.ML__content'));
 assert.equal(await page.$eval('.equation-advanced',e=>e.open),false,'code editor stays collapsed');
 await page.click('math-field');await page.waitForFunction(()=>document.activeElement?.tagName==='MATH-FIELD');await sleep(100);await page.keyboard.type('U');await sleep(100);await page.click('[aria-label="아래첨자"]');await page.keyboard.type('1');await page.keyboard.press('ArrowRight');await page.keyboard.type('=M');await sleep(100);
 console.log('typed:',await page.$eval('math-field',e=>e.value));assert.match(await page.$eval('math-field',e=>e.value),/U_\{?1\}?=M/,'typing edits rendered subscript, not source code');
 await page.$$eval('.equation-examples button',es=>es.find(e=>e.textContent==='합·첨자').click());await sleep(100);const latex=await page.$eval('[aria-label="LaTeX 수식"]',e=>e.value);assert.match(latex,/\\sum_\{i=1\}\^\{n\}/);
 await page.$$eval('.equation-visual-tools button',es=>es.find(e=>e.textContent==='기호 키보드').click());await page.waitForFunction(()=>window.mathVirtualKeyboard.visible);await page.$$eval('.equation-visual-tools button',es=>es.find(e=>e.textContent==='기호 키보드').click());await page.waitForFunction(()=>!window.mathVirtualKeyboard.visible);
 await page.$eval('math-field',e=>e.blur());await page.screenshot({path:'/tmp/ayun-pad-visual-equation.png'});
 await page.click('.math-editor footer .primary');await page.waitForSelector('.tbox[data-sid="formula"] .equation .katex');
 const visible=await page.$eval('.tbox[data-sid="formula"] .equation .katex-html',e=>e.textContent);assert.ok(visible.includes('∑'));assert.ok(!visible.includes('\\sum'));assert.ok(!visible.includes('_{'));assert.ok(await page.evaluate(()=>window.__ayunpad.doc().shapes.get('formula').doc.content[0].content.some(n=>n.type==='equation')));
 await page.screenshot({path:'/tmp/ayun-pad-visual-equation-saved.png'});await (await page.$('.tbox[data-sid="formula"] .equation')).screenshot({path:'/tmp/ayun-pad-formula-result.png'});
 await page.click('.tbox[data-sid="formula"] .equation');await sleep(80);await page.click('.tbox[data-sid="formula"] .equation',{clickCount:2});await page.waitForSelector('math-field');assert.equal(await page.$eval('.equation-advanced',e=>e.open),false);assert.equal(await page.$eval('[aria-label="LaTeX 수식"]',e=>e.value),latex);await page.keyboard.press('Escape');
 assert.deepEqual(errors,[]);assert.deepEqual(failed,[]);console.log('ok visual subscript typing, sum limits, hidden code, symbol keyboard, rendered character insertion and re-edit');
}finally{await browser?.close();server.kill();}
