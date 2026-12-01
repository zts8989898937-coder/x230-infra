'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const html=require('node:fs').readFileSync(__dirname+'/index.html','utf8');
function fixture(quad=true){
 const leaf=id=>({type:'leaf',id});
 const root={type:'split',dir:'h',ratio:.4,a:{type:'split',dir:'v',ratio:.3,a:leaf('1'),b:leaf('2')},b:{type:'split',dir:'v',ratio:.7,a:leaf('3'),b:leaf('4')}};
 if(!quad)root.b=leaf('3');
 const listeners=new Map(),classes=new Set();let saves=0,captured=false;
 const context=vm.createContext({stageEl:{getBoundingClientRect:()=>({left:10,top:20,width:1000,height:800}),setPointerCapture(){captured=true},hasPointerCapture:()=>captured,releasePointerCapture(){captured=false}},document:{body:{classList:{add:(...v)=>v.forEach(x=>classes.add(x)),remove:(...v)=>v.forEach(x=>classes.delete(x))}}},window:{addEventListener:(k,v)=>listeners.set(k,v),removeEventListener:k=>listeners.delete(k)},saveState:()=>saves++});
 vm.runInContext(html.slice(html.indexOf('function computeLayout('),html.indexOf('function applyLayout(')),context);
 const layout=()=>{const panes=[],handles=[];context.computeLayout(root,{x:0,y:0,w:100,h:100},panes,handles);return {panes,handles}};
 context.applyLayout=layout;
 vm.runInContext(html.slice(html.indexOf('function startDrag('),html.indexOf('function render(')),context);
 const drag=(h,x,y,extra={})=>{context.startDrag({button:0,pointerId:8,preventDefault(){}},h,{classList:{add(){}}});listeners.get('pointermove')({pointerId:8,clientX:x,clientY:y,...extra});listeners.get('pointerup')({type:'pointerup',pointerId:8});};
 return {root,layout,drag,listeners,classes,get saves(){return saves},get captured(){return captured}};
}
test('旧四窗错位自动对齐且仅生成贯穿横竖线与中心拖柄',()=>{
 const f=fixture(),{panes,handles}=f.layout();
 assert.equal(f.root.a.ratio,f.root.b.ratio);
 assert.equal(panes[1].box.y,panes[3].box.y);
 assert.equal(handles.filter(h=>h.dir==='v').length,1);
 assert.equal(handles.find(h=>h.dir==='v').len,100);
 assert.equal(handles.find(h=>h.dir==='h').len,100);
 assert.ok(handles.find(h=>h.dir==='cross'));
});
test('拖整条横线同步两列并持久化，竖线只调列宽',()=>{
 const f=fixture();f.drag(f.layout().handles.find(h=>h.dir==='v'),500,500);
 assert.equal(f.root.a.ratio,.6);assert.equal(f.root.b.ratio,.6);assert.equal(f.root.ratio,.4);
 f.drag(f.layout().handles.find(h=>h.dir==='h'),610,100);
 assert.equal(f.root.ratio,.6);assert.equal(f.root.a.ratio,.6);
 assert.equal(f.saves,2);assert.equal(f.listeners.size,0);assert.equal(f.captured,false);assert.equal(f.classes.size,0);
});
test('中心支持触屏四向拖动并限制边界',()=>{
 const f=fixture();const h=f.layout().handles.find(h=>h.dir==='cross');assert.ok(h);
 f.drag(h,660,300,{pointerType:'touch'});
 assert.equal(f.root.ratio,.65);assert.equal(f.root.a.ratio,.35);assert.equal(f.root.b.ratio,.35);
 f.drag(f.layout().handles.find(h=>h.dir==='cross'),-100,2000);
 assert.equal(f.root.ratio,.15);assert.equal(f.root.a.ratio,.85);assert.equal(f.root.b.ratio,.85);
});
test('普通三窗布局保留独立分割线',()=>{
 const f=fixture(false),{handles}=f.layout();assert.equal(handles.length,2);assert.equal(f.root.a.ratio,.3);assert.equal(handles.find(h=>h.dir==='v').len,40);
});
