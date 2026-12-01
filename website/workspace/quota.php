<?php
declare(strict_types=1);

require __DIR__ . '/lib.php';

sf_ws_headers();

if (!sf_ws_authorized()) {
    http_response_code(403);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['error' => 'forbidden'], JSON_UNESCAPED_UNICODE);
    exit;
}

header('Content-Type: application/json; charset=utf-8');

header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');

$force = isset($_GET['force']) && $_GET['force'] === '1';
$file = '/www/wwwroot/192.0.2.10/wp-content/sf-private/quota.json';

// Always prefer live loopback daemon on X230 (18014 -> 3903); fall back to synced cache only if unreachable.
if (function_exists('curl_init')) {
    $liveUrl = 'http://127.0.0.1:18014/live' . ($force ? '?force=1' : '');
    $ch = curl_init($liveUrl);
    if ($ch !== false) {
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT_MS => 1200,
            CURLOPT_TIMEOUT_MS => $force ? 10500 : 3500,
            CURLOPT_HTTPHEADER => ['Accept: application/json'],
        ]);
        $liveBody = curl_exec($ch);
        $httpCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if (is_string($liveBody) && $httpCode === 200) {
            $decoded = json_decode($liveBody, true);
            if (is_array($decoded) && isset($decoded['providers'])) {
                $decoded['source'] = 'live';
                header('X-Quota-Source: live');
                echo json_encode($decoded, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                exit;
            }
        }
    }
}

header('X-Quota-Source: cache');
if (!is_readable($file)) {
    http_response_code(503);
    echo json_encode(['error' => 'quota_unavailable'], JSON_UNESCAPED_UNICODE);
    exit;
}

$raw = @file_get_contents($file);
if ($raw === false || trim($raw) === '') {
    http_response_code(503);
    echo json_encode(['error' => 'quota_empty'], JSON_UNESCAPED_UNICODE);
    exit;
}

echo $raw;
