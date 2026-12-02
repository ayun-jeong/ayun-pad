import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import puppeteer from 'puppeteer-core';

const url=process.env.E2E_URL??'http://localhost:4395/ayun-pad/';
const server=process.env.E2E_URL?null:spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--port','4395','--strictPort'],{stdio:'ignore'});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let browser;
try {
  for(let i=0;i<60;i++){try{if((await fetch(url)).ok)break;}catch{}await sleep(150);}
  browser=await puppeteer.launch({executablePath:process.env.CHROME??'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.setViewport({width:1440,height:1000});
  await page.goto(url,{waitUntil:'networkidle0'});
  await page.waitForSelector('.addnote');await page.click('.addnote');
  await page.waitForFunction(()=>window.__ayunpad?.doc());
  const line=(id,text,depth=1,kind='branch',side=false)=>({type:'line',attrs:{id,depth,kind,side},content:text?[{type:'text',text}]:[]});
  const root='.paper .tbox[data-sid="recovery"]';
  const load=async content=>{
    await page.evaluate(content=>{const m=window.__ayunpad.doc().shapes;m.clear();m.set('recovery',{id:'recovery',t:'text',a:{l:null,r:0,x:6,y:14},bw:88,z:1,c:'k',w:.2,text:'tree',doc:{type:'doc',content}});},content);
    await page.waitForSelector(`${root} .tb-edit`);await sleep(120);
  };
  const focus=async id=>{
    await page.$eval(`${root} .tb-edit`,(editor,id)=>{
      editor.blur();editor.focus();
      const element=editor.querySelector(`[data-id="${id}"]`),range=document.createRange();
      range.selectNodeContents(element);range.collapse(false);
      const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    },id);
    await sleep(100);
  };
  const rows=()=>page.evaluate(()=>window.__ayunpad.doc().shapes.get('recovery').doc.content.map(n=>({id:n.attrs.id,text:n.content?.map(t=>t.text??'').join('')??'',depth:n.attrs.depth,kind:n.attrs.kind,side:n.attrs.side})));
  const cursor=()=>page.$eval(`${root} .tb-edit`,editor=>{
    const selection=window.getSelection(),node=selection.anchorNode;
    const current=(node?.nodeType===Node.ELEMENT_NODE?node:node?.parentElement)?.closest('.ln');
    return {id:current?.dataset.id,focused:document.activeElement===editor,background:current?getComputedStyle(current).backgroundImage:null};
  });
  const mod=await page.evaluate(()=>/Mac/.test(navigator.platform)?'Meta':'Control');
  const undo=async()=>{await page.keyboard.down(mod);await page.keyboard.press('KeyZ');await page.keyboard.up(mod);await sleep(180);};

  await load([line('title','경영학',1,'plain'),line('child','마케팅',2),line('grandchild','STP 전략',3),line('next','재무',1,'plain')]);
  await focus('title');await page.keyboard.press('Enter');await sleep(150);
  assert.deepEqual((await rows()).map(n=>[n.text,n.depth,n.kind]),[['경영학',1,'plain'],['마케팅',2,'branch'],['STP 전략',3,'branch'],['',1,'plain'],['재무',1,'plain']]);
  assert.equal((await cursor()).id,(await rows())[3].id);
  console.log('ok heading Enter preserves existing children and places the new sibling after its subtree');

  await load([line('title','경영학',1,'plain'),line('blank','',2),line('child','STP 전략',3),line('leaf','세분화',4)]);
  await focus('blank');await page.keyboard.press('Enter');await sleep(120);
  assert.deepEqual((await rows()).map(n=>[n.id,n.depth]),[['title',1],['blank',1],['child',2],['leaf',3]]);
  await focus('child');await page.keyboard.down('Shift');await page.keyboard.press('Tab');await page.keyboard.up('Shift');await page.keyboard.press('Tab');await sleep(120);
  assert.deepEqual((await rows()).map(n=>n.depth),[1,1,2,3]);
  console.log('ok empty-parent Enter moves descendants together; Shift+Tab/Tab preserve their relative depths');

  await load([line('title','제목',1,'plain'),line('child','항목',2)]);
  await focus('child');await page.keyboard.press('Enter');await sleep(120);
  const blankId=(await rows()).at(-1).id;
  assert.equal((await cursor()).id,blankId);assert.match((await cursor()).background,/linear-gradient/);
  await page.evaluate(()=>{const m=window.__ayunpad.doc().shapes,s=m.get('recovery'),doc=structuredClone(s.doc);doc.content[0].content[0].text+=' 외부 변경';m.set(s.id,{...s,doc});});
  await sleep(180);
  assert.equal((await cursor()).id,blankId);assert.equal((await cursor()).focused,true);assert.match((await cursor()).background,/linear-gradient/);
  await page.keyboard.press('Tab');await sleep(120);
  assert.equal((await rows()).at(-1).depth,3);assert.equal((await cursor()).id,blankId);assert.match((await cursor()).background,/linear-gradient/);
  console.log('ok external edits above the caret retain its line, focus, visible empty branch and Tab target');

  await load([line('title','제목',1,'plain'),line('child','항목',2)]);
  await focus('child');await sleep(600);await page.keyboard.type('X');await undo();
  assert.equal((await rows())[1].text,'항목');
  await page.keyboard.press('Enter');await sleep(150);
  assert.equal((await rows()).at(-1).text,'');assert.equal((await rows()).at(-1).depth,2);
  assert.equal((await cursor()).focused,true);assert.match((await cursor()).background,/linear-gradient/);
  await page.keyboard.press('Tab');await sleep(120);assert.equal((await rows()).at(-1).depth,3);
  await page.keyboard.down('Shift');await page.keyboard.press('Tab');await page.keyboard.up('Shift');
  await page.keyboard.type('새 가지');await sleep(120);
  const saved=await rows();assert.equal(saved.at(-1).text,'새 가지');assert.equal(saved.at(-1).depth,2);
  await page.screenshot({path:'/tmp/ayun-pad-branch-recovery.png'});
  await page.click('.paper-width-options button:last-child');await page.waitForSelector('.fold-live-window');
  assert.deepEqual(await rows(),saved);
  await page.reload({waitUntil:'networkidle0'});await page.waitForSelector(`${root} .ln`);
  assert.deepEqual(await rows(),saved);assert.deepEqual(errors,[]);
  console.log('ok undo → Enter → Tab/Shift+Tab shows the branch immediately; A4 view and reload retain the saved structure');
} finally {
  await browser?.close();server?.kill();
}
