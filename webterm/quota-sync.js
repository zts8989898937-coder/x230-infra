#!/usr/bin/env node
'use strict';

const http = require('http');
const { execFileSync } = require('child_process');
const { getQuota } = require('./quota');

const REMOTE_PATH = '/www/wwwroot/192.0.2.10/wp-content/sf-private/quota.json';

function fetchDaemonLive() {
  return new Promise((resolve, reject) => {
    const req = http.get('http://127.0.0.1:3903/live', { timeout: 3000 }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`daemon HTTP ${res.statusCode}`));
        try {
          const parsed = JSON.parse(body);
          if (!parsed || !Array.isArray(parsed.providers)) return reject(new Error('invalid daemon payload'));
          resolve(parsed);
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('daemon timeout')));
    req.on('error', reject);
  });
}

async function main() {
  let data;
  try {
    data = await fetchDaemonLive();
  } catch {
    data = await getQuota({ force: false, waitCli: false });
  }

  const payload = JSON.stringify({
    updatedAt: data.updatedAt,
    providers: data.providers,
    vpn: data.vpn,
    usage: data.usage,
    subscriptions: data.subscriptions
  });

  const remoteCmd =
    `umask 027 && tmp="${REMOTE_PATH}.tmp.$$" && cat > "$tmp" && ` +
    `chown www:www "$tmp" && chmod 640 "$tmp" && mv -f "$tmp" "${REMOTE_PATH}"`;

  execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'hk', remoteCmd], {
    input: payload,
    stdio: ['pipe', 'inherit', 'inherit'],
    timeout: 20000
  });

  console.log('synced ok:', data.updatedAt, (data.providers || []).map(p => `${p.id}:${p.status}`).join(','));
  process.exit(0);
}

main().catch(err => {
  console.error('quota-sync failed:', err && err.message ? err.message : err);
  process.exit(1);
});
