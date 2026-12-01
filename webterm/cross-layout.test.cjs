'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require('/usr/lib/node_modules/playwright');
for(const width of [1440,390])test('十字布局浏览器验收 '+width,{timeout:30000},async t=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.WEBTERM_TEST_BROWSER});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width,height:900},hasTouch:true});const errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('console',e=>{if(e.type()==='error')errors.push(e.text())});
 await page.addInitScript(()=>{
 const leaf=id=>({type:'leaf',id:'p'+id,sess:'cross'+id});
 localStorage.setItem('wt_state_v1',JSON.stringify({version:2,seq:1,paneSeq:4,activeId:1,tabs:[{id:1,name:'十字测试',activePaneId:'p1',root:{type:'split',dir:'h',ratio:.5,a:{type:'split',dir:'v',ratio:.3,a:leaf(1),b:leaf(2)},b:{type:'split',dir:'v',ratio:.7,a:leaf(3),b:leaf(4)}}}]}));
 window.EventSource=class extends EventTarget{readyState=1;close(){}};
 });
 await page.route('**/*',r=>{const p=new URL(r.request().url()).pathname;if(p==='/')return r.fulfill({contentType:'text/html',body:fs.readFileSync(__dirname+'/index.html','utf8')});if(p.startsWith('/tty'))return r.fulfill({contentType:'text/html',body:'<body></body>'});return r.fulfill({json:{pending:true,cmds:{},agents:{}}});});
 await page.goto('http://127.0.0.1:3902/');
 // 手机保留原有单窗模式；显式解除媒体限制以验证窄屏四窗触控。
 if(width===390)await page.evaluate(()=>{Object.defineProperty(singlePaneMedia,'matches',{value:false});applyLayout()});
 const stage=await page.locator('#stage').boundingBox();
 assert.equal(await page.locator('.resizer.v').count(),1);
 const row=await page.locator('.resizer.v').boundingBox(),col=await page.locator('.resizer.h').boundingBox();
 assert.ok(Math.abs(row.width-stage.width)<1);assert.ok(Math.abs(col.height-stage.height)<1);
 await page.mouse.move(stage.x+stage.width*.25,row.y+row.height/2);await page.mouse.down();await page.mouse.move(stage.x+stage.width*.25,stage.y+stage.height*.62,{steps:4});await page.mouse.up();
 let ratios=await page.evaluate(()=>[active.root.ratio,active.root.a.ratio,active.root.b.ratio]);assert.ok(Math.abs(ratios[1]-.62)<.01);assert.equal(ratios[1],ratios[2]);
 const center=await page.locator('.resizer.cross').boundingBox();
 assert.equal(await page.locator('.resizer.cross').evaluate(el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el}),true);
 await page.mouse.move(center.x+center.width/2,center.y+center.height/2);await page.mouse.down();await page.mouse.move(stage.x+stage.width*.6,stage.y+stage.height*.4,{steps:4});await page.mouse.up();
 ratios=await page.evaluate(()=>[active.root.ratio,active.root.a.ratio,active.root.b.ratio]);assert.ok(Math.abs(ratios[0]-.6)<.01);assert.ok(Math.abs(ratios[1]-.4)<.01);assert.equal(ratios[1],ratios[2]);
 await page.evaluate(()=>{const h=document.querySelector('.resizer.cross'),r=document.querySelector('#stage').getBoundingClientRect();h.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:91,pointerType:'touch',button:0}));window.dispatchEvent(new PointerEvent('pointermove',{pointerId:91,pointerType:'touch',clientX:r.x+r.width*.7,clientY:r.y+r.height*.55}));window.dispatchEvent(new PointerEvent('pointerup',{pointerId:91,pointerType:'touch'}));});
 assert.deepEqual(await page.evaluate(()=>[active.root.ratio,active.root.a.ratio,active.root.b.ratio].map(x=>Math.round(x*100))),[70,55,55]);
 const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('wt_state_v1')).tabs[0].root);assert.equal(saved.a.ratio,saved.b.ratio);
 const out=__dirname+'/artifacts/cross-20261127-v5';fs.mkdirSync(out,{recursive:true});await page.screenshot({path:out+'/'+width+'.png'});
 assert.deepEqual(errors,[]);
});
