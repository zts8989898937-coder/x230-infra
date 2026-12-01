import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCleanup, config } from './cleanup-idle-sessions.mjs';

const minute = 60000;
function fixture(t, command = 'fish') {
  const dir = mkdtempSync(join(tmpdir(), 'wt-idle-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = 1000000000;
  let session = { id: '$1', name: 'wt-s12-test', identity: '42:1:10', attached: 0, lastAttached: 1,
    activity: 0, panes: [{ id: '%1', command, processes: [command], stamp: 'initial', ttyMtime: 0, activity: 0, safe: true }] };
  const killed = [];
  const cfg = config({ WT_IDLE_STATE_DIR: dir });
  const deps = { list: () => [structuredClone(session)], inspect: () => structuredClone(session),
    kill: s => killed.push(s.name), now: () => now, report: () => {} };
  const run = (dryRun = false) => runCleanup(cfg, deps, dryRun);
  const advance = n => { for (let i = 0; i < n; i += 15) { now += Math.min(15, n - i) * minute; run(); } };
  return { dir, cfg, deps, run, advance, killed, get session() { return session; }, set session(s) { session = s; } };
}
test('attached=1 永不回收', t => { const f=fixture(t); f.session.attached=1; f.run(); f.advance(300); assert.deepEqual(f.killed, []); });
test('非 wt 前缀永不回收', t => { const f=fixture(t); f.session.name='manual'; f.run(); f.advance(300); assert.deepEqual(f.killed, []); });
test('首次 detached 从现在计时', t => { const f=fixture(t); f.run(); assert.deepEqual(f.killed, []); });
test('空壳超过60分钟回收且删除状态', t => { const f=fixture(t); f.run(); f.advance(60); assert.equal(f.killed.length,0); f.advance(1); assert.equal(f.killed.length,1); assert.deepEqual(JSON.parse(readFileSync(join(f.dir,'state.json'))).sessions,{}); });
test('agy 最近 TTY 输出保留', t => { const f=fixture(t,'agy'); f.run(); f.advance(239); f.session.panes[0].ttyMtime=f.deps.now(); f.advance(2); assert.equal(f.killed.length,0); });
test('agy 超过240分钟且 detached 无活动回收', t => { const f=fixture(t,'agy'); f.run(); f.advance(240); assert.equal(f.killed.length,0); f.advance(1); assert.equal(f.killed.length,1); });
test('shell 带后台任务不当空壳杀', t => { const f=fixture(t); f.session.panes[0].processes.push('sleep'); f.run(); f.advance(400); assert.equal(f.killed.length,0); });
test('agent 带外部子任务保留', t => { const f=fixture(t,'codex'); f.session.panes[0].processes.push('python'); f.run(); f.advance(400); assert.equal(f.killed.length,0); });
test('进程活动或画面变化重置计时', t => { const f=fixture(t,'codex'); f.run(); f.advance(239); f.session.panes[0].stamp='changed'; f.advance(2); assert.equal(f.killed.length,0); });
test('两次扫描间重新连接也重置', t => { const f=fixture(t); f.run(); f.advance(60); f.session.lastAttached=2; f.advance(1); assert.equal(f.killed.length,0); });
test('删除前重新连接不杀', t => { const f=fixture(t); f.run(); f.advance(60); f.deps.inspect=()=>({...f.session,attached:1}); f.advance(1); assert.equal(f.killed.length,0); });
test('删除前出现输出不杀', t => { const f=fixture(t); f.run(); f.advance(60); f.deps.inspect=()=>({...f.session,panes:[{...f.session.panes[0],stamp:'new output'}]}); f.advance(1); assert.equal(f.killed.length,0); });
test('多窗格任何一个不安全则保留', t => { const f=fixture(t); f.session.panes.push({...f.session.panes[0],id:'%2',safe:false}); f.run(); f.advance(300); assert.equal(f.killed.length,0); });
test('dry-run 不杀且不修改状态', t => { const f=fixture(t); f.run(); f.advance(60); const before=readFileSync(join(f.dir,'state.json'),'utf8'); f.deps.now=()=>1000000000+61*minute; const result=f.run(true); assert.equal(result[0].action,'would-reclaim'); assert.equal(f.killed.length,0); assert.equal(readFileSync(join(f.dir,'state.json'),'utf8'),before); });
test('非法阈值拒绝启动', () => { assert.throws(()=>config({ WT_IDLE_SHELL_MINUTES:'0' })); });
test('监测中断超过20分钟重新计时', t => { const f=fixture(t); f.run(); f.advance(60); const before=f.deps.now(); f.deps.now=()=>before+30*minute; f.run(); assert.equal(f.killed.length,0); });
test('相同名称的新会话不能继承旧计时', t => { const f=fixture(t); f.run(); f.advance(60); f.session.identity='99:2:20'; f.advance(1); assert.equal(f.killed.length,0); });
test('attached 后再次 detached 重新计时', t => { const f=fixture(t); f.run(); f.advance(60); f.session.attached=1; f.run(); f.session.attached=0; f.advance(1); assert.equal(f.killed.length,0); });
test('状态损坏时停止，不杀会话', t => { const f=fixture(t); f.run(); f.advance(60); return import('node:fs').then(({writeFileSync})=>{ writeFileSync(join(f.dir,'state.json'),'invalid'); assert.throws(()=>f.run()); assert.equal(f.killed.length,0); }); });
test('扫描失败不能抹掉状态', t => { const f=fixture(t); f.run(); const before=readFileSync(join(f.dir,'state.json'),'utf8'); f.deps.list=()=>{throw new Error('tmux unavailable');}; assert.throws(()=>f.run()); assert.equal(readFileSync(join(f.dir,'state.json'),'utf8'),before); });
test('超时多窗格有一个近期活动也保留', t => { const f=fixture(t); f.session.panes.push({...f.session.panes[0],id:'%2'}); f.run(); f.advance(60); f.session.panes[1].ttyMtime=f.deps.now(); f.advance(1); assert.equal(f.killed.length,0); });
test('阈值可覆盖且审计日志轮转', t => { const f=fixture(t); f.cfg.shellMs=1; f.cfg.logBytes=1; f.run(); f.advance(1); assert.equal(f.killed.length,1); const intent=JSON.parse(readFileSync(join(f.dir,'cleanup.jsonl.1'),'utf8')); const done=JSON.parse(readFileSync(join(f.dir,'cleanup.jsonl'),'utf8')); assert.equal(intent.action,'reclaim-intent'); assert.equal(done.action,'reclaimed'); assert.deepEqual(done.commands,['fish']); });
test('实机适配：多窗格读取、进程树与服务端最终连接守卫', async () => {
  const { liveDependencies } = await import('./cleanup-idle-sessions.mjs');
  const calls=[];
  const row='42\t$1\t10\twt-s12-demo\t0\t11\t12\t%1\t123\t/dev/pts/3\tfish\t0\t0\t12';
  const deps=liveDependencies({call:args=>{calls.push(args);return args[0]==='list-panes'?row:args[0]==='capture-pane'?'screen':'';},
    readProcesses:()=>new Map([[123,{pid:123,parent:1,name:'fish',stamp:'stable'}]]),
    statTTY:()=>({mtimeMs:12000}),readIO:()=> 'stable IO'});
  const session=deps.list()[0];
  assert.equal(session.panes[0].safe,true);
  assert.deepEqual(session.panes[0].processes,['fish']);
  assert.equal(session.panes[0].ttyMtime,12000);
  deps.kill(session);
  const guard=calls.at(-1);
  assert.equal(guard[0],'if-shell');
  assert.match(guard[4],/session_attached/);
  assert.match(guard[4],/session_last_attached/);
  assert.equal(guard[5],"kill-session -t '$1'");
});
test('实机适配：TTY无法读取、共享窗口、进程不可见均不安全', async () => {
  const { liveDependencies }=await import('./cleanup-idle-sessions.mjs');
  for (const linked of ['0','1']) {
    const deps=liveDependencies({call:()=>`42\t$1\t10\twt-s12-demo\t0\t11\t12\t%1\t123\t/dev/pts/3\tfish\t0\t${linked}\t12`,
      readProcesses:()=>new Map(),statTTY:()=>{throw new Error('unreadable');}});
    assert.equal(deps.list()[0].panes[0].safe,false);
  }
});
