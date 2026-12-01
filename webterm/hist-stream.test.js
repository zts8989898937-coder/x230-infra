const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {EventEmitter} = require('node:events');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { PassThrough } = require('node:stream');
const { once } = require('node:events');
const requestPolicy = require('./request-policy');
const { validSession } = requestPolicy;

test('history route streams gzip SSE frames before closing and cleans up on disconnect', {timeout:5000}, async t => {
  const source = fs.readFileSync(__dirname + '/server.js', 'utf8');
  const history = source.slice(source.indexOf('function sendJson'), source.indexOf('function readStr'));
  const route = source.slice(source.indexOf('const writeRoutes'), source.indexOf("server.on('connection'"));
  let reply = '首帧答复';
  let gzip;
  const { dispatch, poke, active } = vm.runInNewContext(history + route + `
    ({ dispatch: server.dispatch, poke: () => sessionWatchers.get('fixture').poke(),
       active: () => historyStreamCount + sessionWatchers.size })`, {
    ...requestPolicy, URL, crypto, Buffer, setInterval, clearInterval, setTimeout, clearTimeout,
    zlib: { ...zlib, createGzip: options => (gzip = zlib.createGzip(options)) },
    http: { createServer: (_options, dispatch) => ({ dispatch, address: () => ({port:1234}) }) },
    origins: new Set(), authorize: () => ({cookie:true}),
    captureSessionHistory: (_sess, done) => setImmediate(() => done(null, {turns:[{index:1, reply}]}))
  });

  function request(acceptEncoding) {
    const res = new PassThrough();
    const chunks = [];
    res.on('data', chunk => chunks.push(chunk));
    res.setHeader = () => {};
    res.writeHead = (status, headers) => Object.assign(res, {status, headers});
    t.after(() => res.destroy());
    dispatch({method:'GET', url:'/history-stream?s=fixture&delta=1',
      headers:{host:'127.0.0.1:1234', 'accept-encoding':acceptEncoding}, socket:{remoteAddress:'127.0.0.1'}}, res);
    return { res, chunks };
  }

  const {res, chunks} = request('br, gzip');
  assert.equal(res.status, 200);
  assert.equal(res.headers['Content-Encoding'], 'gzip');
  assert.equal(res.headers.Vary, 'Accept-Encoding');
  assert.equal(res.headers['X-Accel-Buffering'], 'no');
  const gunzip = zlib.createGunzip();
  t.after(() => gunzip.destroy());
  let text = '';
  const frames = [];
  let wake;
  gunzip.setEncoding('utf8').on('data', chunk => {
    text += chunk;
    let end;
    while ((end = text.indexOf('\n\n')) !== -1) {
      frames.push(text.slice(0, end));
      text = text.slice(end + 2);
      wake?.();
    }
  });
  res.pipe(gunzip);
  async function nextFrame() {
    if (!frames.length) await new Promise(resolve => { wake = resolve; });
    return frames.shift();
  }
  assert.equal(await nextFrame(), 'retry: 500');
  assert.deepEqual([...Buffer.concat(chunks).subarray(0, 3)], [0x1f, 0x8b, 0x08]);
  const [firstEvent, firstData] = (await nextFrame()).split('\n');
  assert.equal(firstEvent, 'event: hist');
  assert.equal(JSON.parse(firstData.slice(6)).turns[0].reply, reply);
  reply = '后续答复';
  poke();
  const [tailEvent, tailData] = (await nextFrame()).split('\n');
  assert.equal(tailEvent, 'event: hist-tail');
  assert.equal(JSON.parse(tailData.slice(6)).turn.reply, reply);
  assert.equal(res.writableEnded, false);

  const closed = once(res, 'close');
  const gzipClosed = once(gzip, 'close');
  res.destroy();
  await Promise.all([closed, gzipClosed]);
  assert.equal(active(), 0);
  assert.equal(res.listenerCount('drain'), 0);

  for (const encoding of ['identity', 'gzip;q=0, *;q=1']) {
    const {res:plain, chunks:plainChunks} = request(encoding);
    assert.equal(plain.headers['Content-Encoding'], undefined);
    assert.equal(plain.headers.Vary, 'Accept-Encoding');
    assert.equal(Buffer.concat(plainChunks).toString(), 'retry: 500\n\n');
    const plainClosed = once(plain, 'close');
    plain.destroy();
    await plainClosed;
    assert.equal(active(), 0);
  }
});

test('history stream binds metadata and tails to the delivered revision, and resends edited earlier turns', {timeout:5000}, async t => {
  const source = fs.readFileSync(__dirname + '/server.js', 'utf8');
  const digest = source.slice(source.indexOf('function stableHistoryDigest'), source.indexOf('function handleHistory('));
  const watcher = source.slice(source.indexOf('const sessionWatchers'), source.indexOf('function readStr', source.indexOf('const sessionWatchers')));
  let history = {sess:'fixture', turns:[{index:1, summary:'first', lineCount:1, reply:'aaa'}, {index:2, summary:'last', lineCount:1, reply:'xxx'}]};
  let revision = 0;
  const {handleHistoryStream, poke} = vm.runInNewContext(digest + watcher + '\n({handleHistoryStream, poke: () => sessionWatchers.get("fixture").poke()})', {
    URL, crypto, validSession, setInterval, clearInterval, setTimeout, clearTimeout,
    captureSessionHistory: (_sess, done) => setImmediate(() => done(null, {...structuredClone(history), revision: ++revision}))
  });
  const frames = [];
  let wake;
  const req = Object.assign(new EventEmitter(), {url:'/?s=fixture&delta=1&net=wan', headers:{}});
  const res = Object.assign(new EventEmitter(), {
    writeHead(_status, headers) { assert.equal(headers['X-Accel-Buffering'], 'no'); },
    write(frame) {
      const match = frame.trim().match(/^event: (hist(?:-tail|-meta)?)\ndata: (.+)$/);
      if (!match) return;
      frames.push({event:match[1], data:JSON.parse(match[2])});
      wake?.();
    }
  });
  t.after(() => res.emit('close'));
  handleHistoryStream(req, res);
  const next = async () => {
    if (!frames.length) await new Promise(resolve => { wake = resolve; });
    return frames.shift();
  };
  const original = await next();
  assert.equal(original.event, 'hist');
  history.sessionUsage = {totalTokens: 350};
  poke();
  const metadata = await next();
  assert.equal(metadata.event, 'hist-meta');
  assert.equal(metadata.data.baseDigest, original.data.digest);
  assert.equal(metadata.data.contentDigest, original.data.contentDigest);
  assert.deepEqual(metadata.data.sessionUsage, {totalTokens: 350});
  assert.equal(Object.hasOwn(metadata.data, 'turn'), false);

  history.turns[1].reply = 'yyy';
  history.sessionUsage = null;
  poke();
  const tail = await next();
  assert.equal(tail.event, 'hist-tail');
  await t.test('delta names the prior digest and advances the capture revision', () => {
    assert.equal(tail.data.baseDigest, metadata.data.digest);
    assert.equal(tail.data.sessionUsage, null);
    assert.ok(tail.data.revision > original.data.revision);
  });

  history.turns[0].reply = 'bbb';
  history.turns[1].reply = 'zzz';
  poke();
  const changed = await next();
  await t.test('same-length correction in an earlier reply forces a full frame', () => {
    assert.equal(changed.event, 'hist');
    assert.equal(changed.data.turns[0].reply, 'bbb');
    assert.ok(changed.data.revision > tail.data.revision);
  });
});

test('history digests preserve Braille in a reply', () => {
  const source = fs.readFileSync(__dirname + '/server.js', 'utf8');
  const code = source.slice(source.indexOf('function stableHistoryDigest'), source.indexOf('function handleHistory('));
  const digest = vm.runInNewContext(code + '\nstableHistoryDigest', {crypto});
  assert.notEqual(digest({turns:[{reply:'Braille ⠁'}]}), digest({turns:[{reply:'Braille ⠂'}]}));
});

test('slow stream coalesces pending updates while its socket is backed up', async t => {
  const {EventEmitter} = require('node:events');
  const source = fs.readFileSync(__dirname + '/server.js', 'utf8');
  const digest = source.slice(source.indexOf('function stableHistoryDigest'), source.indexOf('function handleHistory('));
  const watcher = source.slice(source.indexOf('const sessionWatchers'), source.indexOf('function readStr'));
  let reply = 'initial';
  const {handleHistoryStream, poke} = vm.runInNewContext(digest + watcher + '\n({handleHistoryStream, poke: () => sessionWatchers.get("fixture").poke()})', {
    URL, crypto, validSession, setInterval, clearInterval, setTimeout, clearTimeout,
    captureSessionHistory: (_sess, done) => setImmediate(() => done(null, {turns:[{index:1, reply}]}))
  });
  const req = Object.assign(new EventEmitter(), {url:'/?s=fixture&delta=1&net=slow', headers:{}});
  const frames = [];
  const res = Object.assign(new EventEmitter(), {
    writableNeedDrain:false,
    writeHead() {},
    write(frame) {
      frames.push(frame);
      if (frame.startsWith('event: hist')) this.writableNeedDrain = true;
      return !this.writableNeedDrain;
    }
  });
  t.after(() => res.emit('close'));
  handleHistoryStream(req, res);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(frames.filter(s => s.startsWith('event: hist')).length, 1);
  reply = 'middle'; poke();
  await new Promise(resolve => setImmediate(resolve));
  reply = 'latest'; poke();
  await new Promise(resolve => setTimeout(resolve, 480));
  assert.equal(frames.filter(s => s.startsWith('event: hist')).length, 1);
  res.writableNeedDrain = false;
  res.emit('drain');
  assert.equal(frames.filter(s => s.startsWith('event: hist')).length, 2);
  assert.match(frames.at(-1), /latest/);
});

test('a slow-only watcher uses the slow sampling interval', async t => {
  const {EventEmitter} = require('node:events');
  const source = fs.readFileSync(__dirname + '/server.js', 'utf8');
  const digest = source.slice(source.indexOf('function stableHistoryDigest'), source.indexOf('function handleHistory('));
  const watcher = source.slice(source.indexOf('const sessionWatchers'), source.indexOf('function readStr'));
  const delays = [];
  const handle = vm.runInNewContext(digest + watcher + '\nhandleHistoryStream', {
    URL, crypto, validSession, setInterval, clearInterval, clearTimeout,
    setTimeout: (_fn, delay) => delays.push(delay),
    captureSessionHistory: (_sess, done) => setImmediate(() => done(null, {turns:[{reply:'fixture'}]}))
  });
  const req = Object.assign(new EventEmitter(), {url:'/?s=fixture&net=slow', headers:{}});
  const res = Object.assign(new EventEmitter(), {writeHead() {}, write() {}});
  t.after(() => res.emit('close'));
  handle(req, res);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(delays, [450]);
});
