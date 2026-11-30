import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
const port=4386,url=process.env.E2E_URL??`http://localhost:${port}/ayun-pad/`;
const server=process.env.E2E_URL?{kill(){}}:spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--port',String(port),'--strictPort'],{stdio:'ignore'});
let browser;const sleep=ms=>new Promise(r=>setTimeout(r,ms));
try{
 if(process.env.E2E_OCR==='1')fs.rmSync('/tmp/ayun-pad-equation-ocr-output.txt',{force:true});
 for(let i=0;i<60;i++){try{if((await fetch(url)).ok)break;}catch{}await sleep(200);}
 browser=await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,userDataDir:process.env.E2E_OCR==='1'?'/tmp/ayunpad-equation-qa':undefined,args:['--no-first-run']});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>{errors.push(e.message);console.log('PAGE ERROR:',e.message)});page.on('console',m=>{if(['error','log','warn'].includes(m.type()))console.log('browser:',m.text().slice(0,180));});
 await page.setViewport({width:1440,height:1000});await page.goto(url,{waitUntil:'networkidle0'});await page.waitForSelector('.editor');
 await page.$eval('.addnote',e=>e.click());await page.waitForFunction(()=>window.__ayunpad?.doc());
 await page.evaluate(()=>{const d=window.__ayunpad.doc();d.shapes.set('equation-test',{id:'equation-test',t:'text',a:{x:6,y:14},bw:88,z:1,c:'k',w:.2,text:'physics',doc:{type:'doc',content:[{type:'line',content:[{type:'text',text:'physics'}]}]}});});
 await page.waitForSelector('.tbox[data-sid="equation-test"]');await page.click('.tbox[data-sid="equation-test"]',{clickCount:2});await page.$eval('.tbox[data-sid="equation-test"] .tb-edit',e=>e.focus({preventScroll:true}));await page.waitForFunction(()=>document.activeElement?.closest('.tbox')?.getAttribute('data-sid')==='equation-test');
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('ayunpad-equation')));await page.waitForSelector('dialog.math-editor[open]');await page.waitForSelector('math-field');
 for(const label of ['슈뢰딩거','맥스웰','다중 적분','브라켓','행렬','텐서']){
  await page.$$eval('.equation-examples button',(es,label)=>es.find(e=>e.textContent===label).click(),label);
  await page.waitForFunction(()=>document.querySelector('math-field')?.shadowRoot.querySelector('.ML__content')?.textContent.length>0);assert.ok(await page.$eval('math-field',e=>e.value.length>0),`${label} visual formula`);
 }
 console.log('ok physics formula previews');
 await page.$$eval('.equation-examples button',es=>es.find(e=>e.textContent==='맥스웰').click());
 const source=await page.$eval('[aria-label="LaTeX 수식"]',e=>e.value);
 await page.click('.math-editor footer .primary');await sleep(300);await page.waitForSelector('.tbox[data-sid="equation-test"] .equation');
 const saved=await page.evaluate(()=>window.__ayunpad.doc().shapes.get('equation-test'));
 assert.equal(saved.doc.content[0].content.find(n=>n.type==='equation').attrs.latex,source);
 const box=await page.$eval('.tbox[data-sid="equation-test"]',e=>({height:e.getBoundingClientRect().height,math:e.querySelector('.equation').getBoundingClientRect().height}));assert.ok(box.height>=box.math-2,'multiline equation is not clipped');
 // Double click edits the same atomic equation and Escape cancels without changes.
 await page.click('.tbox[data-sid="equation-test"] .equation');await sleep(80);await page.click('.tbox[data-sid="equation-test"] .equation',{clickCount:2});await page.waitForSelector('dialog.math-editor[open]');await page.waitForSelector('math-field');
 assert.equal(await page.$eval('[aria-label="LaTeX 수식"]',e=>e.value),source);await page.keyboard.press('Escape');
 assert.equal(await page.evaluate(()=>window.__ayunpad.doc().shapes.get('equation-test').doc.content[0].content.find(n=>n.type==='equation').attrs.latex),source);
 console.log('ok insert, multiline height, double click and cancel');
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('ayunpad-equation')));await page.waitForSelector('dialog.math-editor[open]');await page.waitForSelector('math-field');
 await page.$$eval('.equation-examples button',(es,label)=>es.find(e=>e.textContent===label).click(),process.env.E2E_OCR_EXAMPLE??'슈뢰딩거');
 await page.screenshot({path:'/tmp/ayun-pad-equation-editor.png'});
 await page.$eval('math-field',e=>e.blur());const preview=await page.$('.equation-visual-field');await preview.screenshot({path:'/tmp/ayun-pad-equation-ocr-input.png'});
 if(process.env.E2E_OCR==='1'){
  await page.$eval('input[type="file"][accept*="image/png"]',e=>e.removeAttribute('disabled'));
  const input=await page.$('input[type="file"][accept*="image/png"]');await input.uploadFile('/tmp/ayun-pad-equation-ocr-input.png');
  if(await page.$('.equation-model button'))await page.click('.equation-model button');
  let last='';const start=Date.now();
  while(Date.now()-start<480000){
   const status=await page.$eval('.math-editor',e=>({busy:!!e.querySelector('[aria-busy="true"]'),text:e.querySelector('[role="status"]')?.textContent??'',error:e.querySelector('[role="alert"]')?.textContent??'',latex:e.querySelector('textarea').value}));
   if(status.text!==last){console.log('ocr:',status.text);last=status.text;}
   if(status.error)throw new Error(status.error);
   if(!status.busy&&Date.now()-start>1000){fs.writeFileSync('/tmp/ayun-pad-equation-ocr-output.txt',status.latex);assert.match(status.latex,/partial/);assert.match(status.latex,/nabla/);if(!process.env.E2E_OCR_EXAMPLE)assert.match(status.latex,/hbar/);assert.ok(await page.$eval('math-field',e=>e.value.length>0),'OCR fills visual formula');assert.equal(await page.$('.equation-error[role="alert"]'),null,'OCR result must be valid LaTeX');console.log('ok REAL on-device OCR:',status.latex);break;}
   await sleep(1000);
  }
  assert.ok(fs.existsSync('/tmp/ayun-pad-equation-ocr-output.txt'),'OCR completed');
 }
 await page.keyboard.press('Escape');await page.evaluate(()=>window.dispatchEvent(new Event('beforeprint')));await page.waitForSelector('.print-root .equation .katex');
 assert.ok(await page.$('.print-root .equation .katex-mathml'));await page.evaluate(()=>document.fonts.ready);await page.emulateMediaType('print');assert.ok(await page.$$eval('.drawbar',es=>es.every(e=>getComputedStyle(e).display==='none')),'editing toolbar must not print');await page.pdf({path:'/tmp/ayun-pad-equations.pdf',format:'A4',preferCSSPageSize:true,printBackground:true});await page.emulateMediaType('screen');await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
 await page.reload({waitUntil:'networkidle0'});await page.waitForSelector('.tbox[data-sid="equation-test"] .equation .katex');assert.equal(await page.$eval('.tbox[data-sid="equation-test"] .equation',e=>e.dataset.latex),source);await page.screenshot({path:'/tmp/ayun-pad-equations-saved.png'});
 assert.deepEqual(errors,[]);console.log('ok print preserves typeset equations; no page errors');
}finally{await browser?.close();server.kill();}
