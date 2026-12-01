const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
// Small DOM harness for the production renderer; geometry is covered separately by Playwright.
class Element {
 constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.attributes={};this.hidden=false;this.textContent='';this.scrollTop=0;this.clientHeight=200;this.offsetTop=0;this.offsetHeight=38;this.listeners={};this.className='';this.classList={add:c=>this.className+=' '+c,contains:c=>this.className.split(' ').includes(c)}}
 append(...nodes){for(const n of nodes){n.remove();n.parentElement=this;this.children.push(n)}}
 appendChild(n){this.append(n)}
 insertBefore(n,anchor){n.remove();n.parentElement=this;const i=this.children.indexOf(anchor);this.children.splice(i<0?this.children.length:i,0,n)}
 replaceChildren(...nodes){for(const c of this.children)c.parentElement=null;this.children=[];this.append(...nodes)}
 remove(){if(this.parentElement){const p=this.parentElement;p.children=p.children.filter(c=>c!==this);this.parentElement=null}}
 setAttribute(k,v){this.attributes[k]=v}
 getAttribute(k){return this.attributes[k]}
 addEventListener(k,f){this.listeners[k]=f}
 showModal(){this.open=true}
 close(){this.open=false;this.listeners.close?.()}
 focus(){}
 get firstElementChild(){return this.children[0]}
 get lastElementChild(){return this.children.at(-1)}
 querySelector(selector){const m=selector.match(/data-native-option="(\d+)"/);return m?this.children.find(c=>c.dataset.nativeOption===m[1]):null}
}
function setup(){
 const source=fs.readFileSync(process.env.WEBTERM_TEST_INDEX||__dirname+'/index.html','utf8');
 const start=source.indexOf('  const nativeElement = '),end=source.indexOf('  const readScreen = ',start);
 const sent=[];const st={data:{menuActive:'No matches'},renderSlashOutput(){}};const panel=new Element('section');
 vm.runInNewContext(source.slice(start,end),{st,panel,paneEl:{dataset:{paneId:'p1'}},document:{createElement:tag=>new Element(tag),querySelectorAll:()=>[]},setText:(el,text)=>el.textContent=text,updateScreenText:(el,text)=>el.textContent=text,terminalKeys:{up:'\x1b[A',down:'\x1b[B',left:'\x1b[D',right:'\x1b[C',tab:'\t'},enqueueTerminalAction(){},queueKey:(...args)=>sent.push(args)});
 return {st,panel,sent};
}
test('短菜单保留提示符、状态和分隔线，主次按键分离',()=>{
 const {st,panel}=setup();st.renderNativeMenu(null,'No matches\n────\n>\n────\n\n\x1b[0m  \n');
 const v=st.nativeView;assert.equal(panel.hidden,false);assert.equal(v.body.textContent,'No matches\n────\n>\n────');assert.equal(v.body.hidden,false);
 assert.equal(v.actions.children.map(b=>b.dataset.nativeAction).join(','),'up,down,confirm,close');
 assert.equal(v.secondary.hidden,true);assert.equal(v.secondary.children.length,5);
 v.more.listeners.click();assert.equal(v.secondary.hidden,false);assert.equal(v.more.getAttribute('aria-expanded'),'true');
 v.more.listeners.click();assert.equal(v.secondary.hidden,true);
 st.renderNativeMenu(null,'短内容\n\n');assert.equal(v.body.hidden,false);assert.equal(v.body.textContent,'短内容');
});
test('空原生列表禁用确认，可重新填充、点选和导航',()=>{
 const {st}=setup();const menu={agent:'agy',kind:'conversations',title:'Conversations',options:[],selected:-1,query:''};
 st.renderNativeMenu(menu);let v=st.nativeView;assert.equal(v.body.children.length,1);assert.equal(v.buttons.get('confirm').disabled,true);
 st.renderNativeMenu({...menu,options:[{label:'会话一'},{label:'会话二'}],selected:1});
 assert.equal(st.nativeView,v);assert.equal(v.body.children.length,2);assert.equal(v.body.children[1].getAttribute('aria-pressed'),'true');assert.equal(v.buttons.get('confirm').disabled,false);
 st.renderNativeMenu(null);assert.equal(st.nativeView,null);
});
test('菜单键盘操作保留输入草稿，并将横向菜单导航映射到左右键',()=>{
 const html=fs.readFileSync(__dirname+'/index.html','utf8');
 const start=html.indexOf("  root.addEventListener('keydown', e => {",html.indexOf('// The compose box keeps focus'));
 const source=html.slice(start,html.indexOf('  st.syncScreenMenu = ',start));
 const input={value:'草稿',closest(){return null}};
 const st={inputEl:input,nativeMenu:{axis:'horizontal'},data:{menuActive:'menu'}};
 const sent=[],messages=[];let handler;
 vm.runInNewContext(source,{st,root:{addEventListener:(type,fn)=>handler=fn},panel:{},queueKey:key=>sent.push(key),toast:text=>messages.push(text)});
 const event=key=>({key,target:input,preventDefault(){this.prevented=true},stopImmediatePropagation(){}});
 const enter=event('Enter');handler(enter);assert.equal(input.value,'草稿');assert.equal(enter.prevented,true);assert.equal(sent.length,0);assert.equal(messages.length,1);
 input.value='';handler(event('ArrowDown'));handler(event('ArrowUp'));assert.equal(sent.join(','),'right,left');
});
test('导航按键发送完整且无多余字符的终端序列',()=>{
 const html=fs.readFileSync(__dirname+'/index.html','utf8');const start=html.indexOf('  const terminalKeys = {');
 const keys=vm.runInNewContext(html.slice(start,html.indexOf('  const setText = ',start))+'\nterminalKeys');
 assert.equal(keys.right,'\x1b[C');assert.equal(keys.left,'\x1b[D');assert.equal(keys.up,'\x1b[A');assert.equal(keys.down,'\x1b[B');
});

test('只裁剪尾部空行，保留开头、内部空行和输入提示',()=>{
 const {st}=setup();const text='\n搜索提示\n\n> missing query\nNo matches\n────';
 st.renderNativeMenu(null,text+'\n\n');assert.equal(st.nativeView.body.textContent,text);assert.equal(st.nativeView.body.hidden,false);
});
test('默认仅显示提示条，浮层关闭不发 Esc，菜单退出自动关闭',()=>{
 const {st,panel,sent}=setup();st.renderNativeMenu(null,'No matches\n> query');const v=st.nativeView;
 assert.equal(v.dialog.open,undefined);assert.equal(v.collapse.textContent,'打开菜单');assert.equal(v.summary.textContent,'No matches');
 v.collapse.listeners.click();assert.equal(v.dialog.open,true);
 v.dialog.children[0].lastElementChild.listeners.click();assert.equal(v.dialog.open,false);assert.deepEqual(sent,[]);
 v.collapse.listeners.click();st.renderNativeMenu(null,'No matches\n> refreshed');assert.equal(st.nativeView,v);assert.equal(v.dialog.open,true);
 st.renderNativeMenu(null);assert.equal(v.dialog.open,false);assert.equal(panel.hidden,true);
});
test('模态浮层接管方向、确认、Tab 和 Esc，横向菜单自动映射',()=>{
 const {st,sent}=setup();st.renderNativeMenu({title:'模型',kind:'model',axis:'horizontal',options:[{label:'模型一'}],selected:0});
 const v=st.nativeView;v.collapse.listeners.click();
 for(const key of ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Enter','Tab','Escape']){
  const e={key,target:v.body,preventDefault(){this.prevented=true},stopImmediatePropagation(){}};
  v.dialog.listeners.keydown(e);assert.equal(e.prevented,true);
 }
 assert.equal(sent.map(x=>x[0]).join(','),'left,right,left,right,confirm,tab,cancel');
 assert.equal(v.actions.children.map(b=>b.dataset.nativeAction).join(','),'left,right,confirm,cancel');
});
test('菜单切换时保持浮层打开，来源和摘要不会混用其他窗格',()=>{
 const {st}=setup();st.renderNativeMenu(null,'No matches');st.nativeView.collapse.listeners.click();
 st.renderNativeMenu({title:'模型',kind:'model',options:[{label:'当前模型'}],selected:0});
 assert.equal(st.nativeView.dialog.open,true);assert.equal(st.nativeView.summary.textContent,'当前模型');
 const other=setup();other.st.renderNativeMenu(null,'No matches');assert.equal(other.st.nativeView.dialog.open,undefined);
});

test('Pointer Events 分割线拖动限制比例，并在取消后清理监听与保存',()=>{
 const html=fs.readFileSync(__dirname+'/index.html','utf8');const code=html.slice(html.indexOf('function startDrag('),html.indexOf('function render(){'));
 const listeners=new Map();let layouts=0,saved=0;const classes=new Set();
 const h={dir:'h',split:{ratio:.5},pBox:{x:50,w:50}};
 const start=vm.runInNewContext(code+'\nstartDrag',{stageEl:{getBoundingClientRect:()=>({left:0,top:0,width:1000,height:800})},document:{body:{classList:{add:(...c)=>c.forEach(x=>classes.add(x)),remove:(...c)=>c.forEach(x=>classes.delete(x))}}},window:{addEventListener:(k,f)=>listeners.set(k,f),removeEventListener:k=>listeners.delete(k)},applyLayout:()=>layouts++,saveState:()=>saved++});
 start({button:0,pointerId:3,preventDefault(){}},h,{classList:{add(){}}});
 listeners.get('pointermove')({pointerId:4,clientX:900});assert.equal(h.split.ratio,.5);
 listeners.get('pointermove')({pointerId:3,clientX:900});assert.equal(h.split.ratio,.8);
 listeners.get('pointermove')({pointerId:3,clientX:1000});assert.equal(h.split.ratio,.85);
 listeners.get('pointercancel')({type:'pointercancel',pointerId:3});assert.equal(listeners.size,0);assert.equal(saved,1);assert.equal(layouts,2);assert.equal(classes.size,0);
});

test('快速双击排队选择后仍确认一次，不因 nativeBusy 丢失',async()=>{
 const html=fs.readFileSync(__dirname+'/index.html','utf8');
 const code=html.slice(html.indexOf('  const queuedActions = '),html.indexOf('  let pressedOption;'));
 const menu={title:'模型',kind:'model',agent:'agy',signature:'models',selected:0,options:[{label:'一'},{label:'二'}]};
 let current={...menu};const sent=[];
 const st={nativeMenu:menu,data:{menuActive:'模型'},sess:'fixture',syncScreenMenu(data){this.nativeMenu=data.nativeMenu}};
 const paneEl={classList:{contains:()=>true}};
 const queue=vm.runInNewContext(code+'\nqueueKey',{
  st,paneEl,terminalKeys:{up:'\x1b[A',down:'\x1b[B'},isOpenHistOverlay:()=>true,isWebtermPaused:()=>false,
  readScreen:async()=>{await Promise.resolve();return {nativeMenu:{...current}}},
  sendRawToPane:async(_pane,raw)=>{sent.push(raw);current.selected+=raw.split('\x1b[B').length-1;return true},
  clearTimeout(){},setTimeout(){},toast:message=>assert.fail(message),panel:{},setTaskStatus(){}
 });
 const first=queue('select','',1);const second=queue('select','',1);const confirm=queue('select-confirm','',1);
 await Promise.all([first,second,confirm]);
 assert.deepEqual(sent,['\x1b[B','\r']);assert.equal(st.nativeBusy,false);
});

test('窗口调度列出所有窗格，聚焦与换位均保持来源标签页约束',()=>{
 const html=fs.readFileSync(__dirname+'/index.html','utf8');const code=html.slice(html.indexOf('function showWindowSchedule(){'),html.indexOf('function startDrag('));
 const leaves=[{id:'p1',sess:'one'},{id:'p2',sess:'two'}];const active={root:{},activePaneId:'p1'};
 const host=new Element('body');const trigger=new Element('button');const swaps=[];let renders=0;
 const context={active,document:{getElementById:id=>id==='window-schedule'?trigger:host.children.find(x=>x.id===id),createElement:t=>new Element(t),body:host},Option:class extends Element{constructor(text,value){super('option');this.textContent=text;this.value=value}},listLeaves:()=>leaves,paneHistState:new Map(),paneEls:new Map(),setPaneFocus:id=>active.activePaneId=id,render:()=>renders++,focusPaneById(){},togglePaneMaximize:id=>active.maxPaneId=id,swapPanePositions:(...args)=>swaps.push(args)};
 const show=vm.runInNewContext(code+'\nshowWindowSchedule',context);
 show();let panel=host.firstElementChild;assert.equal(panel.open,true);assert.equal(panel.children.length,4);
 assert.ok(panel.children[2].firstElementChild.textContent.includes('one'));
 panel.children[3].children[1].onclick();assert.equal(active.activePaneId,'p2');assert.equal(renders,1);assert.equal(host.children.length,0);
 show();panel=host.firstElementChild;const select=panel.children[2].lastElementChild;select.value='p2';select.onchange();assert.deepEqual(swaps,[['p1','p2']]);
 show();panel=host.firstElementChild;panel.children[3].children[2].onclick();assert.equal(active.maxPaneId,'p2');
});
