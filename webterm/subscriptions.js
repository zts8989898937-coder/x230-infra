'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const LEDGER_PATH = process.env.WEBTERM_SUBSCRIPTIONS_PATH || path.join(os.homedir(), 'agent-share/工作产出/01-文档报告/整机管理/订阅与到期台账.md');

function cleanCell(s) {
  return String(s || '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/~~/g, '')
    .trim();
}

function parseIsoDate(text) {
  const m = String(text || '').match(/(20\d{2})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function daysUntil(isoDate) {
  if (!isoDate) return null;
  // 按 Asia/Shanghai 当天 0 点计算剩余天数
  const nowStr = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  const a = Date.parse(`${nowStr}T00:00:00+08:00`);
  const b = Date.parse(`${isoDate}T00:00:00+08:00`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

function calcLevel(days, isAlert, statusText) {
  if (isAlert) return days !== null && days <= 7 ? 'crit' : 'warn';
  if (/已到期|已弃用|封存|到期不管/.test(statusText || '')) return 'muted';
  if (days === null) return 'pending';
  if (days < 0) return 'muted';
  if (days <= 7) return 'crit';
  if (days <= 30) return 'warn';
  return 'ok';
}

function getSubscriptions() {
  const out = {
    updatedAt: new Date().toISOString(),
    sourcePath: '整机管理/订阅与到期台账.md',
    alerts: [],
    active: [],
    ignored: [],
    summary: { urgentCount: 0, soonCount: 0, activeCount: 0, pendingCount: 0 }
  };

  let raw = '';
  try {
    raw = fs.readFileSync(LEDGER_PATH, 'utf8');
  } catch (e) {
    out.error = 'ledger_unreadable';
    return out;
  }

  const lines = raw.split(/\r?\n/);
  let section = '';
  let subSection = '';
  let headers = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('## ')) {
      section = line.replace(/^##\s+/, '').trim();
      subSection = '';
      headers = null;
      continue;
    }
    if (line.startsWith('### ')) {
      subSection = line.replace(/^###\s+/, '').trim();
      headers = null;
      continue;
    }

    // 解析紧急提醒块（兼容 - / * / 1. 列表）
    if (section.includes('紧急提醒') && /^(?:[-*]|\d+\.)\s+/.test(line)) {
      const title = cleanCell(line.replace(/^(?:[-*]|\d+\.)\s+/, ''));
      const due = parseIsoDate(title);
      const days = daysUntil(due);
      out.alerts.push({
        name: title.replace(/^【[^】]+】\s*/, ''),
        category: '紧急变更',
        dueDate: due,
        daysLeft: days,
        level: calcLevel(days, true, '')
      });
      continue;
    }

    // 跳过硬件设备与待补录清单（工作台主要展示订阅/服务器/会员状态）
    if (section.includes('硬件设备') || section.includes('待补录')) {
      continue;
    }

    // 解析 Markdown 表格
    if (line.startsWith('|') && line.endsWith('|')) {
      const cols = line.slice(1, -1).split('|').map(cleanCell);
      if (cols.every(c => /^:?-{2,}:?$/.test(c))) continue;
      if (!headers) {
        headers = cols;
        continue;
      }
      const row = {};
      headers.forEach((h, idx) => { row[h] = cols[idx] || ''; });

      const name = row['项目'] || cols[0] || '';
      if (!name) continue;
      const statusText = row['状态'] || '';
      const dueRaw = row['到期时间'] || row['下次续费 / 扣费日'] || row['到期/扣费时间'] || '';
      const cost = row['费用与周期'] || row['套餐与周期'] || row['套餐'] || '';
      const due = parseIsoDate(dueRaw);
      const days = daysUntil(due);

      // 跳过已弃用/免费无到期项
      if (/已弃用|免费版/.test(statusText) || /免费版/.test(cost)) continue;

      let category = '其他';
      if (section.includes('服务器')) category = '服务器/域名';
      else if (section.includes('网络与代理')) category = '网络代理';
      else if (section.includes('AI')) category = 'AI 会员';
      else if (section.includes('云存储')) category = '云与 App';

      const isIgnored = subSection.includes('已关续费') || /到期不管|已到期/.test(statusText) || /已到期/.test(dueRaw);
      const item = {
        name,
        category,
        cost: cost && cost !== '待确认' ? cost : '',
        dueDate: due,
        dueText: due || (dueRaw.includes('按量') ? '按量计费' : '待确认'),
        daysLeft: days,
        status: statusText.replace(/^[✅⚠️❌]\s*/, ''),
        level: calcLevel(days, false, isIgnored ? '到期不管' : statusText)
      };

      if (isIgnored) {
        out.ignored.push(item);
      } else {
        out.active.push(item);
      }
    } else if (line === '') {
      headers = null;
    }
  }

  // 排序：有明确剩余天数的按天数升序排前面，待确认/按量排后面
  out.active.sort((a, b) => {
    const ad = a.daysLeft === null ? 99999 : a.daysLeft;
    const bd = b.daysLeft === null ? 99999 : b.daysLeft;
    return ad - bd;
  });
  out.ignored.sort((a, b) => {
    const ad = a.daysLeft === null ? 99999 : a.daysLeft;
    const bd = b.daysLeft === null ? 99999 : b.daysLeft;
    return ad - bd;
  });

  const activeUrgent = out.active.filter(i => i.daysLeft !== null && i.daysLeft <= 7);
  out.summary.urgentCount = activeUrgent.length;
  out.summary.alertCount = out.alerts.length;
  out.summary.soonCount = out.active.filter(i => i.daysLeft !== null && i.daysLeft > 7 && i.daysLeft <= 30).length;
  out.summary.activeCount = out.active.length;
  out.summary.pendingCount = out.active.filter(i => i.daysLeft === null && i.dueText === '待确认').length;

  return out;
}

module.exports = { getSubscriptions };
