import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import puppeteer from 'puppeteer-core';
const port=4387,url=process.env.E2E_URL??`http://localhost:${port}/ayun-pad/`;
const server=process.env.E2E_URL?{kill(){}}:spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--port',String(port),'--strictPort'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let browser;
try{
 for(let i=0;i<60;i++){try{if((await fetch(url)).ok)break;}catch{}await sleep(200);}
 browser=await puppeteer.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:1440,height:1000});await page.goto(url,{waitUntil:'networkidle0'});await page.waitForSelector('.editor');await page.$eval('.addnote',e=>e.click());
 await page.click('[data-top-menu="insert"]');await page.$$eval('.panel.insert button',es=>es.find(e=>e.textContent==='수식 · 캡처 인식').click());await page.waitForSelector('.math-editor[open]');
 // Image clipboard is isolated from the canvas until explicitly applied.
 await page.evaluate(()=>{const c=document.createElement('canvas');c.width=800;c.height=300;const x=c.getContext('2d');x.fillStyle='white';x.fillRect(0,0,800,300);x.fillStyle='black';x.font='60px serif';x.fillText('E = mc²',50,160);c.toBlob(blob=>{const dt=new DataTransfer();dt.items.add(new File([blob],'formula.png',{type:'image/png'}));document.querySelector('.math-editor textarea').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));});});
 await page.waitForSelector('.equation-image img');assert.equal(await page.evaluate(()=>[...window.__ayunpad.doc().shapes.values()].filter(s=>s.t==='image').length),0);
 const source=await page.$eval('.equation-image img',e=>e.src);await page.click('.equation-image-fallback');await page.waitForFunction(()=>[...window.__ayunpad.doc().shapes.values()].some(s=>s.t==='image'));
 const id=await page.evaluate(()=>[...window.__ayunpad.doc().shapes.values()].find(s=>s.t==='image').id);
 await page.evaluate(id=>{const m=window.__ayunpad.doc().shapes;m.set(id,{...m.get(id),group:'physics'});m.set('companion',{id:'companion',t:'rect',a:{x:5,y:10},b:{x:20,y:20},group:'physics',c:'k',w:.2,z:5});},id);
 const initial=await page.evaluate(id=>window.__ayunpad.doc().shapes.get(id),id),companion=await page.evaluate(()=>window.__ayunpad.doc().shapes.get('companion'));
 await sleep(500);const point=await page.$eval(`.paper [data-sid="${id}"]:is(image,svg)`,e=>{const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};});await page.mouse.click(point.x,point.y,{count:2});await page.waitForSelector('.image-editor[open] .image-edit-stage svg');
 await page.click('.image-crop-options button');await page.$$eval('.image-editor footer button',es=>es.find(e=>e.textContent==='수식으로 변환').click());await page.waitForSelector('.math-editor[open] .equation-image img');
 const cropped=await page.$eval('.equation-image img',async e=>{await e.decode();return {w:e.naturalWidth,h:e.naturalHeight,src:e.src};});assert.equal(cropped.w,cropped.h);assert.notEqual(cropped.src,source);
 // Dialog editing keys must not move or delete the selected canvas image/group.
 await page.waitForSelector('math-field');await page.click('math-field');await page.keyboard.press('Backspace');await page.keyboard.press('ArrowDown');assert.deepEqual(await page.evaluate(id=>window.__ayunpad.doc().shapes.get(id),id),initial);
 await page.$$eval('.equation-examples button',es=>es.find(e=>e.textContent==='행렬').click());await page.click('.math-editor footer .primary');await page.waitForSelector(`.tbox[data-sid="${id}"] .equation`);
 const converted=await page.evaluate(id=>window.__ayunpad.doc().shapes.get(id),id);assert.equal(converted.t,'text');assert.equal(converted.group,'physics');assert.deepEqual(converted.a,initial.a);assert.equal(converted.z,initial.z);assert.deepEqual(await page.evaluate(()=>window.__ayunpad.doc().shapes.get('companion')),companion);
 const mod=await page.evaluate(()=>/Mac/.test(navigator.platform)?'Meta':'Control');await page.keyboard.down(mod);await page.keyboard.press('KeyZ');await page.keyboard.up(mod);await sleep(200);assert.deepEqual(await page.evaluate(id=>window.__ayunpad.doc().shapes.get(id),id),initial);
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('ayunpad-equation')));await page.waitForSelector('.math-editor[open]');await page.setViewport({width:390,height:844});await page.$$eval('.equation-examples button',es=>es.find(e=>e.textContent==='텐서').click());await page.waitForSelector('math-field');assert.ok(await page.$eval('math-field',e=>e.value.includes('mu')));assert.ok(await page.$eval('.math-editor',e=>e.getBoundingClientRect().width<=390));await page.screenshot({path:'/tmp/ayun-pad-equation-mobile.png'});await page.keyboard.press('Escape');assert.deepEqual(errors,[]);
 console.log('ok real insert menu, capture paste isolation, original-image fallback, cropped grouped-image conversion, undo, keyboard isolation and mobile layout');
}finally{await browser?.close();server.kill();}
