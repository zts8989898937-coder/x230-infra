<?php
declare(strict_types=1);
// 私人工作区入口。只有持有口令链接（?k=）的浏览器能拿到签名 cookie，其余一律 403。
// 前端 portal 通过 status.php 读取授权状态，决定 WORKSPACE 星体显示“可进入”还是“无权限访问”。
require __DIR__ . '/lib.php';

sf_ws_headers();

$secret = sf_ws_secret();

if (isset($_GET['out'])) {
    setcookie(SF_WS_COOKIE, '', [
        'expires' => time() - 3600,
        'path' => '/workspace/',
        'secure' => true,
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    header('Location: /workspace/', true, 302);
    exit;
}

if (isset($_GET['k'])) {
    $token = (string) ($secret['token'] ?? '');
    $given = (string) $_GET['k'];
    if ($token !== '' && strlen($given) === strlen($token) && hash_equals($token, $given)) {
        setcookie(SF_WS_COOKIE, sf_ws_grant(), [
            'expires' => time() + SF_WS_TTL,
            'path' => '/workspace/',
            'secure' => true,
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
        // 立刻把口令从地址栏抹掉：任何截图、历史记录、referer 都不该带上它。
        header('Location: /workspace/', true, 302);
        exit;
    }
    http_response_code(403);
    echo sf_ws_shell('NO ACCESS — Still Floating', 'WORKSPACE / PRIVATE', <<<'HTML'
        <div class="denied">
          <span class="stamp">KEY REJECTED / 口令无效</span>
          <h1>口令已失效</h1>
          <p>换一条链接，或者用口令进入。</p>
          <a class="back" href="/">← 回到入口</a>
        </div>
        HTML);
    exit;
}

// 口令登录：本人换设备时不用翻聊天记录里的长链接。
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') {
    $pass = (string) ($secret['pass'] ?? '');
    $given = (string) ($_POST['pw'] ?? '');
    $ok = $pass !== '' && strlen($given) <= 200 && sf_ws_rate_ok() && hash_equals($pass, $given);
    if ($ok) {
        sf_ws_clear_failures();
        setcookie(SF_WS_COOKIE, sf_ws_grant(), [
            'expires' => time() + SF_WS_TTL,
            'path' => '/workspace/',
            'secure' => true,
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
        header('Location: /workspace/', true, 302);
        exit;
    }
    sf_ws_note_failure();
    http_response_code(403);
    echo sf_ws_shell('NO PERMISSION — Still Floating', 'WORKSPACE / PRIVATE', <<<'HTML'
        <div class="denied">
          <span class="stamp">WRONG KEY / 口令不对</span>
          <h1>口令不对</h1>
          <p>再输一次；连续错 8 次锁 10 分钟。</p>
          <form method="post" class="gate">
            <input type="password" name="pw" autocomplete="current-password" placeholder="PASSPHRASE / 口令" aria-label="工作区口令" autofocus>
            <button type="submit">ENTER / 进入</button>
          </form>
          <a class="back" href="/">← 回到入口</a>
        </div>
        HTML);
    exit;
}

// CLI 预览开关：SF_WS_PREVIEW=1 时跳过授权检查，本地直接渲染整页用于截图。
// HTTP 请求拿不到这个环境变量，线上不受影响。
$preview = PHP_SAPI === 'cli' && getenv('SF_WS_PREVIEW') === '1';

if (!$preview && !sf_ws_authorized()) {
    http_response_code(403);
    echo sf_ws_shell('NO PERMISSION — Still Floating', 'WORKSPACE / PRIVATE', <<<'HTML'
        <div class="denied">
          <span class="stamp">NO PERMISSION / 无权限访问</span>
          <h1>私人工作区</h1>
          <p>需要口令。</p>
          <form method="post" class="gate">
            <input type="password" name="pw" autocomplete="current-password" placeholder="PASSPHRASE / 口令" aria-label="工作区口令">
            <button type="submit">ENTER / 进入</button>
          </form>
          <a class="back" href="/">← 回到入口</a>
        </div>
        HTML);
    exit;
}

$codeUrl = (string) ($secret['code_url'] ?? 'https://agent.example.com/code/');
$codeQuery = (string) (parse_url($codeUrl, PHP_URL_QUERY) ?? '');
$codeLanUrl = 'https://192.0.2.30:8444/code/' . ($codeQuery !== '' ? '?' . $codeQuery : '');
$lan = 'http://192.0.2.30';

// 增删就改这里：一间舱 = 一组，一行 = 一个入口。id 要和星轨节点对应。
$groups = [
    [
        'id' => 'core', 'num' => '01', 'cn' => '屏幕', 'en' => 'CORE',
        'items' => [
            ['id' => 'dsh', 'primary' => true, 'label' => 'DSH / 会话工作台', 'sub' => 'agent.example.com', 'href' => 'https://agent.example.com/', 'lan_href' => $lan . ':3082/', 'lan_sub' => '192.0.2.30:3082', 'tag' => 'MAIN'],
            ['id' => 'vscode', 'primary' => true, 'label' => 'VS Code / 远程编辑器', 'sub' => 'code serve-web', 'href' => $codeUrl, 'lan_href' => $codeLanUrl, 'lan_sub' => '192.0.2.30:8444', 'tag' => 'IDE'],
            ['id' => 'webterm', 'primary' => true, 'label' => 'X230 终端 / 命令行', 'sub' => 'term · 折叠对话', 'href' => sprintf('https://%s.demo.example.com/', 'term'), 'lan_href' => $lan . ':3902/', 'lan_sub' => '192.0.2.30:3902', 'tag' => 'PUBLIC'],
            ['id' => 'gitea', 'label' => 'Gitea / 代码仓库', 'sub' => 'git', 'href' => sprintf('https://%s.demo.example.com/', 'git'), 'lan_href' => $lan . ':3895/', 'lan_sub' => '192.0.2.30:3895', 'tag' => 'PUBLIC'],
            ['label' => 'GitHub / 代码', 'sub' => 'zts8989898937-coder', 'href' => 'https://github.com/zts8989898937-coder?tab=repositories', 'tag' => 'CLOUD'],
            ['id' => 'jupyter', 'label' => 'JupyterLab / 交互计算', 'sub' => 'jupyter', 'href' => sprintf('https://%s.demo.example.com/', 'jupyter'), 'lan_href' => $lan . ':3888/', 'lan_sub' => '192.0.2.30:3888', 'tag' => 'GATE'],
            ['label' => '专属写作台 / 音乐与算法', 'sub' => '/workspace/write/', 'href' => '/workspace/write/', 'tag' => 'MAIN'],
            ['label' => '博客后台 / WordPress', 'sub' => 'stillfloating.top/wp-admin', 'href' => 'https://stillfloating.top/wp-admin/', 'tag' => 'PUBLIC'],
        ],
    ],
    [
        'id' => 'file', 'num' => '02', 'cn' => '硬盘', 'en' => 'FILE',
        'items' => [
            ['id' => 'files', 'primary' => true, 'label' => 'FileBrowser Quantum / 文件管理', 'sub' => 'files', 'href' => sprintf('https://%s.demo.example.com/', 'files'), 'lan_href' => $lan . ':3889/', 'lan_sub' => '192.0.2.30:3889', 'tag' => 'PUBLIC'],
            ['id' => 'alist', 'primary' => true, 'label' => 'OpenList / 多源网盘', 'sub' => 'alist', 'href' => sprintf('https://%s.demo.example.com/', 'alist'), 'lan_href' => $lan . ':3890/', 'lan_sub' => '192.0.2.30:3890', 'tag' => 'PUBLIC'],
            ['label' => 'copyparty / 全能文件服务', 'sub' => '192.0.2.30:3906 · 断点续传/WebDAV', 'href' => $lan . ':3906/', 'tag' => 'LAN'],
            ['id' => 'pdf', 'label' => 'Stirling PDF / 文档工具', 'sub' => 'pdf', 'href' => sprintf('https://%s.demo.example.com/', 'pdf'), 'lan_href' => $lan . ':3891/', 'lan_sub' => '192.0.2.30:3891', 'tag' => 'GATE'],
            ['label' => 'Google Drive / 主云盘', 'sub' => '30 TB Ultra · 工作产出', 'href' => 'https://drive.google.com/', 'tag' => 'CLOUD'],
        ],
    ],
    [
        'id' => 'note', 'num' => '03', 'cn' => '键盘', 'en' => 'NOTE',
        'items' => [
            ['id' => 'memos', 'primary' => true, 'label' => 'Memos / 轻量备忘', 'sub' => 'memos', 'href' => sprintf('https://%s.demo.example.com/', 'memos'), 'lan_href' => $lan . ':3892/', 'lan_sub' => '192.0.2.30:3892', 'tag' => 'PUBLIC'],
            ['id' => 'board', 'label' => 'Excalidraw / 手绘白板', 'sub' => 'board', 'href' => sprintf('https://%s.demo.example.com/', 'board'), 'lan_href' => $lan . ':3898/', 'lan_sub' => '192.0.2.30:3898', 'tag' => 'GATE'],
            ['id' => 'draw', 'label' => 'draw.io / 架构图表', 'sub' => 'draw', 'href' => sprintf('https://%s.demo.example.com/', 'draw'), 'lan_href' => $lan . ':3900/', 'lan_sub' => '192.0.2.30:3900', 'tag' => 'GATE'],
        ],
    ],
    [
        'id' => 'feed', 'num' => '04', 'cn' => '音乐影视', 'en' => 'FEED',
        'items' => [
            ['id' => 'music', 'primary' => true, 'label' => 'Navidrome / 音乐库', 'sub' => 'music', 'href' => sprintf('https://%s.demo.example.com/', 'music'), 'lan_href' => $lan . ':3896/', 'lan_sub' => '192.0.2.30:3896', 'tag' => 'PUBLIC'],
            ['id' => 'rss', 'label' => 'Miniflux / RSS 订阅', 'sub' => 'rss', 'href' => sprintf('https://%s.demo.example.com/', 'rss'), 'lan_href' => $lan . ':3894/', 'lan_sub' => '192.0.2.30:3894', 'tag' => 'PUBLIC'],
            ['id' => 'video', 'label' => 'Jellyfin / 影音库', 'sub' => 'video', 'href' => sprintf('https://%s.demo.example.com/', 'video'), 'lan_href' => $lan . ':3897/', 'lan_sub' => '192.0.2.30:3897', 'tag' => 'PUBLIC'],
        ],
    ],
    [
        'id' => 'watch', 'num' => '05', 'cn' => '风扇', 'en' => 'WATCH',
        'items' => [
            ['id' => 'kuma', 'primary' => true, 'label' => 'Uptime Kuma / 服务监控', 'sub' => 'kuma', 'href' => sprintf('https://%s.demo.example.com/', 'kuma'), 'lan_href' => $lan . ':3893/', 'lan_sub' => '192.0.2.30:3893', 'tag' => 'PUBLIC'],
            ['label' => 'Dozzle / 容器实时日志', 'sub' => '192.0.2.30:3907 · Docker Logs', 'href' => $lan . ':3907/', 'tag' => 'LAN'],
            ['label' => 'Beszel / 多机监控', 'sub' => '192.0.2.30:3905 · Docker/VPS', 'href' => $lan . ':3905/', 'tag' => 'LAN'],
            ['label' => 'X230 状态 / 本机看板', 'sub' => '192.0.2.30:3081', 'href' => $lan . ':3081/', 'tag' => 'LAN'],
            ['label' => 'Netdata / 实时指标', 'sub' => '192.0.2.30:19999', 'href' => $lan . ':19999/', 'tag' => 'LAN'],
        ],
    ],
    [
        'id' => 'home', 'num' => '00', 'cn' => '老家', 'en' => 'REMOTE',
        'items' => [
            ['label' => '香港服务器 / 主站节点', 'primary' => true, 'sub' => '192.0.2.11 · stillfloating.top', 'href' => 'https://stillfloating.top/', 'tag' => 'PUBLIC'],
            ['label' => '备份快照 / 云端归档', 'sub' => '05-备份归档 · Ultra', 'href' => 'https://drive.google.com/', 'tag' => 'CLOUD'],
        ],
    ],
];

$panels = '';
$orbitTags = '';
$chips = '';

foreach ($groups as $g) {
    $primaryRows = '';
    $regularRows = '';
    foreach ($g['items'] as $it) {
        $tag = (string) ($it['tag'] ?? '');
        $tagCls = 'tag';
        $dotKind = 'pub';
        if ($tag === 'LAN') {
            $tagCls .= ' tag-lan';
            $dotKind = 'lan';
        } elseif ($tag === 'GATE') {
            $tagCls .= ' tag-gate';
            $dotKind = 'gate';
        } elseif ($tag === 'PUBLIC') {
            $tagCls .= ' tag-pub';
            $dotKind = 'pub';
        } elseif ($tag === 'MAIN' || $tag === 'IDE') {
            $tagCls .= ' tag-core';
            $dotKind = 'pub';
        }
        $lanHref = (string) ($it['lan_href'] ?? '');
        $lanSub = (string) ($it['lan_sub'] ?? '');
        $appId = (string) ($it['id'] ?? '');
        $isPrimary = !empty($it['primary']);
        $search = strtolower($it['label'] . ' ' . $it['sub'] . ' ' . $it['href'] . ' ' . $lanSub . ' ' . $lanHref . ' ' . $tag . ' ' . $g['cn'] . ' ' . $g['en']);

        $parts = array_map('trim', explode('/', $it['label'], 2));
        $titleMain = $parts[0] !== '' ? $parts[0] : $it['label'];
        $titleRole = $parts[1] ?? '';
        $titleHtml = $titleRole !== ''
            ? '<span class="it-label">' . sf_ws_e($titleMain) . '<em class="it-role">' . sf_ws_e($titleRole) . '</em></span>'
            : '<span class="it-label">' . sf_ws_e($it['label']) . '</span>';

        $featCls = $isPrimary ? ' is-primary' : '';
        $dotHtml = $isPrimary ? '' : '<span class="it-dot is-' . $dotKind . '" aria-hidden="true"></span>';

        if ($lanHref !== '') {
            $rowHtml = '<div class="item item-dual' . $featCls . '" data-app="' . sf_ws_e($appId) . '"'
                . ' data-pub-href="' . sf_ws_e($it['href']) . '" data-lan-href="' . sf_ws_e($lanHref) . '"'
                . ' data-pub-sub="' . sf_ws_e($it['sub']) . '" data-lan-sub="' . sf_ws_e($lanSub) . '"'
                . ' data-pub-tag="' . sf_ws_e($tag) . '" data-pub-dot="' . $dotKind . '" data-search="' . sf_ws_e($search) . '">'
                . '<a class="item-main" href="' . sf_ws_e($it['href']) . '" target="_blank" rel="noopener">'
                . $dotHtml
                . '<span class="it-text">' . $titleHtml . '<span class="it-sub">' . sf_ws_e($it['sub']) . '</span></span>'
                . '<span class="it-right"><span class="' . $tagCls . '">' . sf_ws_e($tag) . '</span><span class="it-arr" aria-hidden="true">↗</span></span>'
                . '</a>'
                . '</div>';
        } else {
            $rowHtml = '<a class="item' . $featCls . '" href="' . sf_ws_e($it['href']) . '" target="_blank" rel="noopener" data-search="' . sf_ws_e($search) . '">'
                . $dotHtml
                . '<span class="it-text">' . $titleHtml . '<span class="it-sub">' . sf_ws_e($it['sub']) . '</span></span>'
                . '<span class="it-right"><span class="' . $tagCls . '">' . sf_ws_e($tag) . '</span><span class="it-arr" aria-hidden="true">↗</span></span>'
                . '</a>';
        }
        if ($isPrimary) {
            $primaryRows .= $rowHtml;
        } else {
            $regularRows .= $rowHtml;
        }
    }

    $countStr = count($g['items']) . ' 项';
    $bodyHtml = '';
    if ($primaryRows !== '') {
        $bodyHtml .= '<div class="items-featured" aria-label="' . sf_ws_e($g['cn'] . '常用入口') . '">' . $primaryRows . '</div>';
    }
    if ($regularRows !== '') {
        $bodyHtml .= '<nav class="items" aria-label="' . sf_ws_e($g['cn']) . '">' . $regularRows . '</nav>';
    }

    $panels .= '<section class="panel-sec" data-panel="' . sf_ws_e($g['id']) . '" data-num="' . sf_ws_e($g['num']) . '" data-en="' . sf_ws_e($g['en']) . '" data-count="' . count($g['items']) . '">'
        . '<header class="ph">'
        . '<div class="ph-main"><span class="ph-num">' . sf_ws_e($g['num']) . '</span>'
        . '<h2>' . sf_ws_e($g['cn']) . '</h2>'
        . '<span class="ph-en">' . sf_ws_e($g['en']) . '</span></div>'
        . '<span class="ph-count">' . sf_ws_e($countStr) . '</span></header>'
        . $bodyHtml . '</section>';

    $orbitTags .= '<button type="button" class="horbit-tag" data-zone="' . sf_ws_e($g['id'])
        . '" aria-label="' . sf_ws_e($g['num'] . ' ' . $g['cn']) . '">'
        . '<span class="orbit-num">' . sf_ws_e($g['num']) . '</span>'
        . '<span class="orbit-en">' . sf_ws_e($g['cn']) . '</span></button>';

    $chips .= '<button class="ws-chip" type="button" data-jump="' . sf_ws_e($g['id']) . '">'
        . '<span>' . sf_ws_e($g['num']) . '</span>' . sf_ws_e($g['cn']) . '</button>';
}
$chips .= '<button class="ws-chip" type="button" data-jump="all">全部</button>';
$totalItems = array_sum(array_map(static function ($g) { return count($g['items']); }, $groups));
?>
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<meta name="theme-color" content="#07080a">
<title>工作区 — Still Floating</title>
<link rel="stylesheet" href="/workspace/ws.css?v=33">
</head>
<body>
<header class="snav" id="snav">
  <div class="snav-bar">
    <div class="snav-id">
      <span class="snav-mark" aria-hidden="true"></span>
      <a class="snav-name" href="/workspace/">STILL FLOATING</a>
      <span class="snav-meta">WORKSPACE</span>
    </div>

    <div class="snav-actions">
      <div class="ws-net-all" role="group" aria-label="全局切换公网或局域网">
        <button type="button" class="net-all-btn is-on" data-net-all="pub">公网</button>
        <button type="button" class="net-all-btn" data-net-all="lan">局域网</button>
      </div>
      <button type="button" class="snav-link" id="snav-search-btn">搜索<kbd>⌘K</kbd></button>
      <a class="snav-link snav-hide-sm" href="/workspace/write/">写作</a>
      <a class="snav-link snav-hide-sm" href="https://stillfloating.top/?sf_blog=1">博客</a>
      <a class="snav-link snav-hide-sm" href="/">入口</a>
      <a class="snav-link" href="/workspace/?out=1">锁上</a>
    </div>
  </div>
</header>

<main class="ws-main">
  <section class="ws-stage" id="horbit" aria-label="星轨航点">
    <div class="galaxy-layer" aria-hidden="true">
      <div class="galaxy-img-wrap" id="galaxy-wrap">
        <picture>
          <source srcset="/workspace/galaxy-plate.webp?v=1" type="image/webp">
          <img class="galaxy-img" src="/workspace/galaxy-plate.jpg?v=1" alt="" decoding="async">
        </picture>
      </div>
    </div>
    <canvas id="pt-canvas" aria-hidden="true"></canvas>
    <nav class="horbit-labels" id="horbit-waypoints" aria-label="星轨舱室切换">
      <?= $orbitTags ?>
    </nav>
    <div class="stage-coord stage-tr" aria-hidden="true">34°47′N · 114°21′E</div>
  </section>

  <aside class="ws-rail" aria-label="工作台与状态">
    <div class="ws-tel-strip" role="region" aria-label="状态概览">
      <button type="button" class="tel-cell" id="ws-quota-toggle" aria-expanded="false" aria-controls="ws-quota-drawer">
        <span class="tel-k"><span>额度</span><span class="tel-dot ok" id="ws-qdot"></span></span>
        <span class="tel-v" id="ws-qchips">读取中…</span>
      </button>
      <button type="button" class="tel-cell" id="ws-subs-toggle" aria-expanded="false" aria-controls="ws-subs-drawer">
        <span class="tel-k"><span>到期</span><span class="tel-dot warn" id="ws-sdot"></span></span>
        <span class="tel-v" id="ws-subs-chips">读取中…</span>
      </button>
      <button type="button" class="tel-cell" id="ws-cf-toggle" aria-expanded="false" aria-controls="ws-cf-drawer">
        <span class="tel-k"><span>刷题</span><span class="tel-dot info" id="ws-cdot"></span></span>
        <span class="tel-v" id="ws-cf-summary">读取中…</span>
      </button>
    </div>

    <div class="ws-drawers">
      <section class="ws-quota" id="ws-quota" aria-label="订阅与 API 额度">
        <div class="ws-quota-drawer" id="ws-quota-drawer" aria-hidden="true">
          <div class="ws-quota-inner">
            <div class="ws-drawer-bar">
              <span id="ws-qtime">--:--</span>
              <div class="ws-qacts">
                <button type="button" class="ws-qbtn" id="ws-qbtn-ccy" title="切换美元 / 人民币主显示">USD $</button>
                <button type="button" class="ws-qbtn" id="ws-qbtn-refresh" title="刷新额度"><span>↻</span></button>
              </div>
            </div>
            <div class="ws-qgrid" id="ws-qgrid"></div>
            <div class="ws-qusage" id="ws-qusage" hidden></div>
          </div>
        </div>
      </section>

      <section class="ws-subs" id="ws-subs" aria-label="订阅与服务器到期提醒">
        <div class="ws-subs-drawer" id="ws-subs-drawer" aria-hidden="true">
          <div class="ws-subs-inner">
            <div class="ws-drawer-bar">
              <span id="ws-subs-meta">到期台账</span>
            </div>
            <div id="ws-subs-body"></div>
          </div>
        </div>
      </section>

      <section class="ws-cf" id="ws-cf" aria-label="Codeforces 与 AtCoder 状态">
        <div class="ws-cf-drawer" id="ws-cf-drawer" aria-hidden="true">
          <div class="ws-cf-drawer-inner">
            <div class="ws-drawer-bar">
              <span id="ws-cf-full">CF / AtCoder</span>
              <div class="ws-qacts">
                <a class="ws-qbtn" href="https://codeforces.com/profile/zhang_tian_si_or_a_li" target="_blank" rel="noopener">CF ↗</a>
                <a class="ws-qbtn" href="https://atcoder.jp/users/cater111" target="_blank" rel="noopener">ABC ↗</a>
                <button type="button" class="ws-qbtn" id="ws-cf-refresh" title="刷新 CF 与 AtCoder 状态"><span>↻</span></button>
              </div>
            </div>
            <div class="ws-cf-grid" id="ws-cf-grid"></div>
          </div>
        </div>
      </section>
    </div>

    <nav class="ws-chips" role="tablist" aria-label="切换舱室">
      <?= $chips ?>
    </nav>

    <section class="ws-deck" id="ws-deck" data-mode="one">
      <div class="panel-stack">
        <?= $panels ?>
      </div>
    </section>

    <footer class="ws-foot">
      <span class="ws-foot-met">X230 <span id="ws-met">-- 天 --:--:--</span> · <?= $totalItems ?> 项</span>
      <span class="ws-foot-keys">← → 切舱 · ⌘K 搜索</span>
    </footer>
  </aside>
</main>

<div class="ws-pal" id="ws-pal" role="dialog" aria-modal="true" aria-label="快速检索工作区" aria-hidden="true">
  <div class="ws-pal-box">
    <div class="ws-pal-head">
      <span class="ws-pal-prefix">搜索</span>
      <input type="search" id="ws-pal-input" aria-label="搜索工作区入口" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="ws-pal-list" placeholder="输入服务名、端口、域名或标签…" autocomplete="off">
      <button type="button" class="ws-pal-esc" id="ws-pal-esc">ESC</button>
    </div>
    <ul class="ws-pal-list" id="ws-pal-list" role="listbox" aria-label="搜索结果"></ul>
  </div>
</div>

<script src="/workspace/ws.js?v=58"></script>
</body>
</html>
