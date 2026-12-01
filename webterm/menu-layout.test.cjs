const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const out=process.env.WEBTERM_TEST_ARTIFACTS||__dirname+'/artifacts/menu-20261127-v4';fs.mkdirSync(out,{recursive:true});
const {chromium}=require('/usr/lib/node_modules/playwright');
const html=fs.readFileSync(process.env.WEBTERM_TEST_INDEX||__dirname+'/index.html','utf8');
for(const [name,width,height,quad] of [['desktop',1440,900,false],['quad',1440,900,true],['mobile',390,844,false],['short',740,540,true],['keyboard',390,420,false],['tiny',740,420,true]]){
 test(name+' 菜单边界和交互',{timeout:30000},async t=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.WEBTERM_TEST_BROWSER});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width,height},isMobile:width===390,hasTouch:width===390});const errors=[];const sends=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('console',e=>{if(e.type()==='error')errors.push(e.text())});
 await page.addInitScript(quad=>{
 const leaf=n=>({type:'leaf',id:'p'+n,sess:'fixture'+n});
 const root=quad?{type:'split',dir:'h',ratio:.5,a:{type:'split',dir:'v',ratio:.5,a:leaf(1),b:leaf(2)},b:{type:'split',dir:'v',ratio:.5,a:leaf(3),b:leaf(4)}}:leaf(1);
 localStorage.setItem('wt_state_v1',JSON.stringify({version:2,seq:1,paneSeq:4,activeId:1,tabs:[{id:1,name:'菜单验收',activePaneId:'p1',root}]}));
 window.EventSource=class extends EventTarget{readyState=1;close(){}};
 },quad);
 let screen={text:'No matches\n──────────\n>\n──────────\n'+'\n'.repeat(40),menuActive:'No matches',revision:1};
 await page.route('**/*',r=>{const p=new URL(r.request().url()).pathname;
 if(p==='/')return r.fulfill({contentType:'text/html',body:html});
 if(p.startsWith('/tty'))return r.fulfill({contentType:'text/html',body:'<body></body>'});
 if(p==='/screen')return r.fulfill({json:screen});
 if(p==='/send'){const raw=r.request().postDataJSON().raw;sends.push(raw);if(screen.nativeMenu){screen.nativeMenu.selected+=raw.split('\x1b[B').length-1;screen.nativeMenu.selected-=raw.split('\x1b[A').length-1;if(raw.includes('\r'))screen={text:'普通画面',revision:screen.revision+1};}return r.fulfill({json:{ok:true}})}
 return r.fulfill({json:{pending:true,cmds:{},agents:{}}});});
 await page.goto('http://127.0.0.1:3902/');
 await page.evaluate(()=>{for(const pane of document.querySelectorAll('.pane')){const st=ensureHistOverlay(pane);clearInterval(st.liveTimer);pane.classList.add('hist-active');st.root.classList.add('open');applyHistData(pane,{sess:pane.dataset.sess||'fixture1',cmd:'agy',agent:'agy',turns:[{prompt:'上方对话必须保留',reply:'这是菜单上方的历史消息。'}],menuActive:'No matches'});st.syncScreenMenu({text:'No matches\n──────────\n>\n──────────\n'+'\n'.repeat(40),menuActive:'No matches',revision:1},true)}window.st=paneHistState.get(paneEls.get('p1'));});
 const panel=page.locator('.hist-native').first();
 const modal=panel.locator('.hist-native-modal');
 assert.equal(await modal.isVisible(),false);
 async function checkBars(){
  const bars=await page.locator('.hist-bar').evaluateAll(els=>els.filter(e=>e.getClientRects().length).map(e=>{
   const r=e.getBoundingClientRect();return {height:r.height,width:r.width,wrap:getComputedStyle(e).flexWrap,buttons:[...e.querySelectorAll('button')].map(b=>{const q=b.getBoundingClientRect();return q.top>=r.top&&q.bottom<=r.bottom&&q.left>=r.left&&q.right<=r.right})};
  }));for(const b of bars){assert.equal(b.wrap,'nowrap');assert.ok(b.height<=40,JSON.stringify(b));assert.ok(b.buttons.every(Boolean),JSON.stringify(b));}
 }
 await checkBars();assert.ok(await panel.evaluate(e=>e.getBoundingClientRect().height)<=36);
 await page.screenshot({path:path.join(out,name+'-strip.png')});
 const pane=page.locator('.pane[data-pane-id="p1"]');
 assert.equal(await pane.locator('[data-act="filter"]').count(),0);
 assert.equal(await pane.locator('[data-act="live"]').count(),0);
 if(quad && width===1440){
  const divider=page.locator('.resizer.h');const r=await divider.boundingBox();const old=await page.evaluate(()=>active.root.ratio);
  await page.mouse.move(r.x+r.width/2,r.y+r.height/2);await page.mouse.down();await page.mouse.move(r.x+45,r.y+r.height/2);await page.mouse.up();assert.notEqual(await page.evaluate(()=>active.root.ratio),old);
  await page.evaluate(()=>{const handle=document.querySelector('.resizer.h'),r=handle.getBoundingClientRect();handle.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:9,pointerType:'touch',button:0,clientX:r.x+6,clientY:r.y+20}));window.dispatchEvent(new PointerEvent('pointermove',{pointerId:9,pointerType:'touch',clientX:r.x-30,clientY:r.y+20}));window.dispatchEvent(new PointerEvent('pointerup',{pointerId:9,pointerType:'touch'}));});
  assert.equal(await page.locator('body.dragging-split').count(),0);
 }
 const tree=await page.evaluate(()=>JSON.stringify(active.root));
 const frame=await page.evaluate(()=>{window.fixtureFrame=paneEls.get('p1').querySelector('iframe');return true});
 await pane.locator('[data-act="maximize"]').click();assert.equal(await page.locator('.pane.on').count(),1);
 await pane.locator('[data-act="maximize"]').click();assert.equal(await page.evaluate(()=>JSON.stringify(active.root)),tree);
 assert.equal(await page.evaluate(()=>fixtureFrame===paneEls.get('p1').querySelector('iframe')),true);await checkBars();
 await page.locator('#window-schedule').click();const schedule=page.locator('#window-schedule-panel');
 assert.equal(await schedule.locator('.schedule-row').count(),quad?4:1);
 if(quad){await schedule.locator('select').first().selectOption('p2');assert.equal(await page.evaluate(()=>listLeaves(active.root)[0].id),'p2');}
 else await schedule.getByRole('button',{name:'关闭',exact:true}).click();
 await pane.locator('.hist-input').fill('未发送的草稿');await pane.locator('.hist-input').press('Enter');assert.deepEqual(sends,[]);assert.equal(await pane.locator('.hist-input').inputValue(),'未发送的草稿');
 await panel.getByRole('button',{name:'打开菜单',exact:true}).click();assert.equal(await modal.isVisible(),true);
 async function checkModal(){const m=await modal.evaluate(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height,vw:innerWidth,vh:innerHeight,buttons:[...e.querySelectorAll('.hist-native-actions button,.hist-native-modal-head button')].map(b=>{const q=b.getBoundingClientRect();return q.top>=r.top&&q.bottom<=r.bottom&&q.left>=r.left&&q.right<=r.right&&b.contains(document.elementFromPoint(q.x+q.width/2,q.y+q.height/2))})}});assert.ok(m.x>=0&&m.y>=0&&m.right<=m.vw&&m.bottom<=m.vh,JSON.stringify(m));assert.ok(Math.abs(m.x-(m.vw-m.width)/2)<2);assert.ok(m.buttons.every(Boolean),JSON.stringify(m));}
 await checkModal();assert.equal(await modal.locator('.hist-native-preview').innerText(),'No matches\n──────────\n>\n──────────');
 await modal.getByRole('button',{name:'关闭菜单浮层',exact:true}).click();assert.equal(await modal.isVisible(),false);assert.deepEqual(sends,[]);
 await panel.getByRole('button',{name:'打开菜单',exact:true}).click();
 await modal.getByRole('button',{name:'更多按键',exact:true}).click();await modal.locator('[data-native-action="tab"]').click();await page.waitForFunction(()=>!st.nativeBusy);assert.deepEqual(sends,['\t']);
 screen={text:Array.from({length:80},(_,i)=>'菜单内容 '+i).join('\n'),menuActive:'No matches',revision:2};
 await page.evaluate(s=>st.syncScreenMenu(s,true),screen);await checkModal();
 assert.ok(await modal.locator('.hist-native-preview').evaluate(e=>e.scrollHeight>e.clientHeight));
 await modal.locator('.hist-native-preview').evaluate(e=>e.scrollTo({top:100,behavior:'instant'}));assert.ok(await modal.locator('.hist-native-preview').evaluate(e=>e.scrollTop)>0);
 await page.screenshot({path:path.join(out,name+'-modal.png')});
 await page.evaluate(()=>st.syncScreenMenu({text:'普通画面',revision:3},true));assert.equal(await modal.isVisible(),false);
 screen={text:'模型菜单',revision:4,nativeMenu:{agent:'agy',title:'模型',kind:'model',signature:'models',selected:0,options:Array.from({length:40},(_,i)=>({label:'模型 '+i}))}};
 await page.evaluate(s=>st.syncScreenMenu(s,true),screen);await panel.getByRole('button',{name:'打开菜单',exact:true}).click();
 assert.equal(await modal.locator('[data-native-option="0"]').getAttribute('aria-pressed'),'true');
 screen.nativeMenu.selected=39;await page.evaluate(s=>st.syncScreenMenu(s,true),screen);
 assert.ok(await modal.locator('.hist-native-options').evaluate(e=>e.scrollTop)>0);await checkModal();
 await page.screenshot({path:path.join(out,name+'-options.png')});
 await modal.locator('[data-native-option="39"]').dblclick();await page.waitForFunction(()=>!st.nativeBusy);
 assert.equal(sends.at(-1),'\r');
 // Sending schedules the first /screen capture even with liveTimer disabled.
 // One missing-menu capture is deliberately retained to tolerate CLI redraws.
 await page.waitForFunction(()=>!st.liveBusy && st.screenMenuMiss);
 assert.equal(await modal.isVisible(),true);
 // Supply the next periodic capture that clearInterval(st.liveTimer) removed.
 await page.evaluate(()=>st.refreshLive(true));
 await page.waitForFunction(()=>!st.nativeView?.dialog.open);
 assert.deepEqual(errors,[]);console.log(name,'0 console error');
 });
}
