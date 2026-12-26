// 実ブラウザ操作（Chrome Headless CDP）E2E 検証スクリプト
// 全10ツール＋トップ＋404を実際にクリック操作・実行完了まで走らせ、以下を自動検査する:
// 1) JavaScript ランタイム例外 0件
// 2) alert / confirm / prompt 等のブロッキングダイアログ 0件
// 3) ツールページ（全10種）および /404.html での外部オリジン通信（extRequests）完全 0件
// 4) サンプル投入→実処理実行→成果物・結果表示まで正常完走
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');
const tempProfileDir = path.join(root, 'workspace/.tmp_e2e_chrome');

const HTTP_PORT = 8201;
const CDP_PORT = 9223;

if (!fs.existsSync(distDir)) {
  console.error('❌ dist/ が見つかりません。先に npm run build を実行してください。');
  process.exit(1);
}
if (!fs.existsSync(tempProfileDir)) {
  fs.mkdirSync(tempProfileDir, { recursive: true });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv; charset=utf-8',
};

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  let filePath = path.join(distDir, urlPath === '/' ? 'index.html' : urlPath);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, 'index.html');
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end();
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

async function callCdp(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 1000000);
    const onMessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.id === id) {
        ws.removeEventListener('message', onMessage);
        if (data.error) reject(new Error(`${method}: ${data.error.message || JSON.stringify(data.error)}`));
        else resolve(data.result);
      }
    };
    ws.addEventListener('message', onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evalJs(ws, expression) {
  const res = await callCdp(ws, 'Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval error');
  }
  return res.result?.value;
}

async function waitFor(ws, expression, timeoutMs = 15000, label = expression) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const val = await evalJs(ws, expression);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timeout (${timeoutMs}ms) waiting for: ${label}`);
}

server.listen(HTTP_PORT, async () => {
  console.log(`E2E HTTP Server listening on port ${HTTP_PORT}`);

  const chromeProc = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    `--user-data-dir=${tempProfileDir}`,
    `--remote-debugging-port=${CDP_PORT}`,
    'about:blank',
  ]);

  let ws = null;
  try {
    let connected = false;
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 700));
      try {
        const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
        const data = await res.json();
        console.log('Connected to:', data.Browser);
        connected = true;
        break;
      } catch {}
    }
    if (!connected) throw new Error('Chrome CDP connection failed');

    const targetsRes = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === 'page');
    if (!pageTarget) throw new Error('No page target');

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve) => ws.addEventListener('open', resolve));

    let currentRequests = [];
    let currentExceptions = [];
    let currentDialogs = [];

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.method === 'Network.requestWillBeSent') {
          currentRequests.push(msg.params?.request?.url || '');
        } else if (msg.method === 'Runtime.exceptionThrown') {
          const ex = msg.params?.exceptionDetails;
          currentExceptions.push(ex?.exception?.description || ex?.text || 'JS Exception');
        } else if (msg.method === 'Page.javascriptDialogOpening') {
          currentDialogs.push(`${msg.params?.type}: ${msg.params?.message}`);
          callCdp(ws, 'Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
        }
      } catch {}
    });

    await callCdp(ws, 'Page.enable');
    await callCdp(ws, 'Network.enable');
    await callCdp(ws, 'Runtime.enable');
    await callCdp(ws, 'Network.setCacheDisabled', { cacheDisabled: true });

    await callCdp(ws, 'Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
      fitWindow: false,
    });

    async function runScenario(name, route, enforceZeroExternal, fn) {
      currentRequests = [];
      currentExceptions = [];
      currentDialogs = [];

      await callCdp(ws, 'Page.navigate', { url: `http://localhost:${HTTP_PORT}${route}` });
      await waitFor(ws, "document.readyState === 'complete'", 10000, `${route} load`);
      await new Promise((r) => setTimeout(r, 350));

      await fn();
      await new Promise((r) => setTimeout(r, 250));

      const extRequests = currentRequests.filter(
        (u) => /^https?:\/\//i.test(u) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(u)
      );

      if (currentExceptions.length > 0) {
        throw new Error(`[${name}] Runtime JS exception: ${currentExceptions.join(' | ')}`);
      }
      if (currentDialogs.length > 0) {
        throw new Error(`[${name}] Blocking dialog triggered: ${currentDialogs.join(' | ')}`);
      }
      if (enforceZeroExternal && extRequests.length > 0) {
        throw new Error(`[${name}] External requests detected (${extRequests.length}): ${extRequests.join(', ')}`);
      }
      console.log(`  ✅ [E2E] ${name} (${route}): PASSED${enforceZeroExternal ? ` [ext=${extRequests.length}, jsErr=0, dialog=0]` : ''}`);
    }

    console.log('\n========================================');
    console.log('Real-Browser Chrome CDP Interactive E2E Audit (13 Scenarios)');
    console.log('========================================');

    // 1. Top page quick filter (now zero-external site-wide!)
    await runScenario('Top Quick Filter Search', '/', true, async () => {
      await evalJs(ws, `document.querySelector('[data-quick-filter="給与明細"]')?.click()`);
      await waitFor(ws, `document.getElementById('tool-search-count')?.textContent === '1件'`, 5000, 'quick filter count');
      const visible = await evalJs(
        ws,
        `Array.from(document.querySelectorAll('[data-tool-row]')).filter((el) => !el.hidden).length`
      );
      if (visible !== 1) throw new Error(`Expected 1 visible tool row, got ${visible}`);
    });

    // 2. 404 page zero ads / zero external
    await runScenario('404 Error Page Zero-Ads', '/404.html', true, async () => {
      const ok = await evalJs(ws, `document.body.innerText.includes('ページは見つかりませんでした')`);
      if (!ok) throw new Error('404 message missing');
    });

    // 3. /csv-masking/
    await runScenario('CSV Sample & Masking', '/csv-masking/', true, async () => {
      await evalJs(ws, `document.getElementById('loadSampleCsvBtn')?.click()`);
      await waitFor(ws, `!document.getElementById('columnSettingsArea')?.classList.contains('hidden')`, 8000, 'csv sample loaded');
      await evalJs(ws, `document.getElementById('processBtn')?.click()`);
      await waitFor(ws, `!document.getElementById('resultSection')?.classList.contains('hidden')`, 8000, 'csv result shown');
      const hasMask = await evalJs(ws, `document.getElementById('resultSection')?.innerText.includes('****')`);
      if (!hasMask) throw new Error('Masked asterisks not found in CSV preview');
    });

    // 4. /exif-remover/ (Both Lossless AND Canvas modes)
    await runScenario('EXIF Lossless & Canvas Mode', '/exif-remover/', true, async () => {
      await evalJs(ws, `document.getElementById('loadSampleExifBtn')?.click()`);
      await waitFor(
        ws,
        `!document.getElementById('exifResultArea')?.classList.contains('hidden') && document.querySelectorAll('#exifFileList > div').length === 3`,
        10000,
        'exif lossless 3 cards'
      );
      await evalJs(ws, `document.getElementById('clearExifListBtn')?.click()`);
      await evalJs(ws, `(() => { const r = document.querySelector('input[name="stripMode"][value="canvas"]'); r.checked = true; })()`);
      await evalJs(ws, `document.getElementById('loadSampleExifBtn')?.click()`);
      await waitFor(
        ws,
        `!document.getElementById('exifResultArea')?.classList.contains('hidden') && document.querySelectorAll('#exifFileList > div').length === 3`,
        10000,
        'exif canvas 3 cards'
      );
    });

    // 5. /office-metadata-wiper/
    await runScenario('Office Metadata + Comment Author Anonymize', '/office-metadata-wiper/', true, async () => {
      await evalJs(ws, `document.getElementById('loadSampleOfficeBtn')?.click()`);
      await waitFor(
        ws,
        `!document.getElementById('officeResultArea')?.classList.contains('hidden') && !document.getElementById('embeddedRiskAlert')?.classList.contains('hidden')`,
        10000,
        'office result + embedded risk alert'
      );
      const alertText = await evalJs(ws, `document.getElementById('embeddedRiskAlert')?.innerText || ''`);
      if (!alertText.includes('外注先 山田花子') || !alertText.includes('匿名化済')) {
        throw new Error(`Unexpected embedded risk alert text: ${alertText}`);
      }
    });

    // 6. /ai-prompt-sanitizer/
    await runScenario('AI Prompt Sanitize & Round-Trip Restore', '/ai-prompt-sanitizer/', true, async () => {
      await evalJs(ws, `document.getElementById('loadSamplePromptBtn')?.click()`);
      await waitFor(
        ws,
        `(document.getElementById('sanitizedPromptTextarea')?.value || '').includes('{{COMPANY_A}}')`,
        8000,
        'sanitized token generated'
      );
      await evalJs(
        ws,
        `(() => {
          const s = document.getElementById('sanitizedPromptTextarea').value;
          const inp = document.getElementById('aiResponseInput');
          inp.value = '要約: ' + s;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        })()`
      );
      await waitFor(
        ws,
        `(document.getElementById('restoredOutputTextarea')?.value || '').includes('株式会社ネクストフロンティア')`,
        5000,
        'round-trip restoration'
      );
    });

    // 7. /log-masking/
    await runScenario('HAR & .env Log Masking', '/log-masking/', true, async () => {
      await evalJs(ws, `document.getElementById('loadSampleHarBtn')?.click()`);
      await waitFor(
        ws,
        `!document.getElementById('resultArea')?.classList.contains('hidden') && (document.getElementById('maskedOutputArea')?.value || document.getElementById('resultArea')?.innerText || '').includes('[REDACTED_COOKIE]')`,
        8000,
        'HAR redacted cookie'
      );
      await evalJs(ws, `document.getElementById('loadSampleEnvBtn')?.click()`);
      await waitFor(
        ws,
        `(document.getElementById('maskedOutputArea')?.value || document.getElementById('resultArea')?.innerText || '').includes('[REDACTED_SECRET]')`,
        8000,
        'ENV redacted secret'
      );
    });

    // 8. /contract-diff/
    await runScenario('Contract Myers Diff & Diff-Only Toggle', '/contract-diff/', true, async () => {
      await evalJs(ws, `document.getElementById('loadSampleNdaBtn')?.click()`);
      await waitFor(
        ws,
        `document.querySelectorAll('#diffOutputContainer tr').length > 3`,
        8000,
        'diff table rendered'
      );
      const totalRows = await evalJs(ws, `document.querySelectorAll('#diffOutputContainer tr').length`);
      await evalJs(ws, `(() => { const t = document.getElementById('diffOnlyToggle'); t.checked = true; t.dispatchEvent(new Event('change')); })()`);
      await waitFor(
        ws,
        `document.querySelectorAll('#diffOutputContainer tr').length < ${totalRows}`,
        5000,
        'diffOnly filtered rows'
      );
    });

    // 9. /id-watermark/
    await runScenario('ID Card Watermark Canvas Render', '/id-watermark/', true, async () => {
      await evalJs(ws, `document.getElementById('loadSampleIdBtn')?.click()`);
      await waitFor(
        ws,
        `(() => {
          const c = document.getElementById('previewCanvas');
          const b = document.getElementById('downloadBtn');
          return c && !c.classList.contains('hidden') && c.width > 0 && b && !b.disabled;
        })()`,
        8000,
        'watermark preview canvas ready'
      );
    });

    // 10. /local-mosaic/
    await runScenario('Local Mosaic Sample & Canvas Render', '/local-mosaic/', true, async () => {
      await evalJs(ws, `document.getElementById('loadSampleMosaicBtn')?.click()`);
      await waitFor(
        ws,
        `(() => {
          const w = document.getElementById('mosaicWorkspace');
          const c = document.getElementById('mosaicEditorCanvas');
          return w && !w.classList.contains('hidden') && c && c.width > 0;
        })()`,
        10000,
        'mosaic workspace canvas ready'
      );
    });

    // 11. /pdf-redaction/
    await runScenario('PDF Risk Detection & Irreversible Rasterize', '/pdf-redaction/', true, async () => {
      await evalJs(ws, `document.getElementById('loadSamplePdfRedactBtn')?.click()`);
      await waitFor(
        ws,
        `(() => {
          const w = document.getElementById('redactWorkspace');
          const c = document.getElementById('pdfRenderCanvas');
          const b = document.getElementById('detectedRisksBanner');
          return w && !w.classList.contains('hidden') && c && c.width > 0 && b && !b.classList.contains('hidden');
        })()`,
        15000,
        'pdf redaction sample + auto-detect loaded'
      );
      await evalJs(ws, `document.getElementById('executeRedactionBtn')?.click()`);
      await waitFor(
        ws,
        `(() => {
          const s = document.getElementById('redactStatusBanner');
          return s && !s.hidden && s.textContent.includes('不可逆黒塗り完了');
        })()`,
        20000,
        'pdf redaction completed'
      );
    });

    // 12. /pdf-unlock/
    await runScenario('PDF Unlock Sample Decrypt & Rebuild', '/pdf-unlock/', true, async () => {
      await evalJs(ws, `document.getElementById('loadSamplePayslipBtn')?.click()`);
      await waitFor(
        ws,
        `!document.getElementById('fileInfoArea')?.classList.contains('hidden') && document.getElementById('pdfPassword')?.value === 'test2026'`,
        10000,
        'payslip sample loaded'
      );
      await evalJs(ws, `document.getElementById('unlockBtn')?.click()`);
      await waitFor(
        ws,
        `!document.getElementById('successArea')?.classList.contains('hidden') && (document.getElementById('successTimeText')?.textContent || '').includes('生成ページ数: 1ページ')`,
        20000,
        'pdf unlock finished'
      );
    });

    // 13. /guides/pdf-redaction-copy-paste-leak/ RedactionDemo interactive test
    await runScenario('Guide RedactionDemo Interactive Test', '/guides/pdf-redaction-copy-paste-leak/', true, async () => {
      const canvasW = await evalJs(ws, `document.getElementById('secureRedactionCanvas')?.width || 0`);
      if (canvasW <= 0) throw new Error('secureRedactionCanvas missing or empty');
      await evalJs(ws, `document.getElementById('copyFakeRedactionBtn')?.click()`);
      await waitFor(ws, `!document.getElementById('fakeCopyResult')?.classList.contains('hidden')`, 5000, 'fakeCopyResult visible');
      await evalJs(ws, `document.getElementById('copySecureRedactionBtn')?.click()`);
      await waitFor(ws, `!document.getElementById('secureCopyResult')?.classList.contains('hidden')`, 5000, 'secureCopyResult visible');
    });

    console.log('\n🎉 ALL 13 INTERACTIVE CHROME CDP E2E SCENARIOS PASSED (0 EXTERNAL REQUESTS SITE-WIDE, 0 EXCEPTIONS, 0 DIALOGS)!');
  } catch (err) {
    console.error('\n❌ E2E Browser Audit FAILED:', err);
    process.exitCode = 1;
  } finally {
    try {
      if (ws) ws.close();
    } catch {}
    chromeProc.kill();
    server.close();
    try {
      if (fs.existsSync(tempProfileDir)) {
        fs.rmSync(tempProfileDir, { recursive: true, force: true });
      }
    } catch {}
  }
});
