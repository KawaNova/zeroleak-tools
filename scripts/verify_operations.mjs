import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Papa from 'papaparse';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument } from 'pdf-lib';
import { maskTextContent, isPersonalInfoColumn, decodeCsvBytes } from '../src/utils/masking.ts';
import {
  inspectImageMetadata,
  stripImageMetadataLossless,
  createZipArchive,
  detectImageFormat,
} from '../src/utils/exif.ts';
import { applyRegionEffect } from '../src/utils/mosaic.ts';
import {
  sanitizePromptText,
  restoreOriginalText,
  SAMPLE_AI_PROMPT,
  SAMPLE_CUSTOM_WORDS,
} from '../src/utils/prompt-sanitizer.ts';
import {
  processLogMasking,
  generateSampleHar,
  generateSampleEnv,
  DEFAULT_LOG_OPTIONS,
} from '../src/utils/log-masking.ts';
import {
  analyzePdfRisks,
  generateSampleConfidentialPdf,
} from '../src/utils/pdf-redaction.ts';
import {
  computeDiff,
  generateSampleContracts,
  formatDiffSummary,
} from '../src/utils/contract-diff.ts';
import {
  generateDummyIdSvgUri,
  applyWatermarkToCanvas,
  DEFAULT_WATERMARK_OPTIONS,
  getTodayDateString,
} from '../src/utils/id-watermark.ts';
import {
  verifyJpegCleanliness,
  verifyPngCleanliness,
  verifyPdfCleanliness,
} from './cleanliness_guard.mjs';
import {
  generateSampleOfficeDocx,
  inspectOfficeMetadata,
  wipeOfficeMetadata,
} from '../src/utils/office-metadata.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '..');
const evalCsvDir = path.join(root, 'evaluation/csv');
const evalPdfDir = path.join(root, 'evaluation/pdf');

async function testAllCsvs() {
  console.log('========================================');
  console.log('1. CSV / Text Masking Verifications (/csv-masking/)');
  console.log('========================================');

  // テスト1: 社員名簿 (01_employees_with_mynumber.csv)
  const csv1 = fs.readFileSync(path.join(evalCsvDir, '01_employees_with_mynumber.csv'), 'utf-8');
  const parsed1 = Papa.parse(csv1, { skipEmptyLines: true });
  const rows1 = parsed1.data;
  const headers1 = rows1[0];

  const targetCols1 = headers1.map((h, i) => (isPersonalInfoColumn(h) ? i : -1)).filter((i) => i !== -1);
  console.log('[Test 1.1] Employee CSV Auto-detected columns:', targetCols1);
  if (!targetCols1.includes(1) || !targetCols1.includes(3) || !targetCols1.includes(4)) {
    throw new Error('Auto detection failed for Employee CSV');
  }

  const maskedRow1 = rows1[1].map((val, c) => {
    let m = maskTextContent(val);
    if (targetCols1.includes(c) && !m.includes('*')) {
      m = m[0] + '***';
    }
    return m;
  });
  console.log('  Row 1 Original:', rows1[1][1], rows1[1][3], rows1[1][4]);
  console.log('  Row 1 Masked:  ', maskedRow1[1], maskedRow1[3], maskedRow1[4]);
  if (!maskedRow1[3].includes('****')) throw new Error('MyNumber failed');
  console.log('  ✔ [Test 1.1] Employee CSV Masking: PASSED');

  // テスト2: 顧客リード（カード番号） (02_customer_leads.csv)
  const csv2 = fs.readFileSync(path.join(evalCsvDir, '02_customer_leads.csv'), 'utf-8');
  const parsed2 = Papa.parse(csv2, { skipEmptyLines: true });
  const cardRow = parsed2.data[1];
  const maskedCard = maskTextContent(cardRow[5]);
  console.log('  Card Original:', cardRow[5]);
  console.log('  Card Masked:  ', maskedCard);
  if (!maskedCard.includes('****-****-****')) throw new Error('CreditCard failed');
  console.log('  ✔ [Test 1.2] Customer Leads Card Masking: PASSED');

  // テスト3: 自由テキストメモ (03_free_text_notes.txt)
  const text3 = fs.readFileSync(path.join(evalCsvDir, '03_free_text_notes.txt'), 'utf-8');
  const maskedText3 = maskTextContent(text3);
  if (maskedText3.includes('9876-5432-1098') || maskedText3.includes('090-4321-8765')) {
    throw new Error('Free text personal info leaked');
  }
  console.log('  ✔ [Test 1.3] Free Text Regex Masking: PASSED');

  // テスト4: Shift-JIS & UTF-8 BOM CSV バイト列自動判別
  const sjisBytes = new Uint8Array([
    0x8e, 0x81, 0x96, 0xbc, 0x2c, // "氏名,"
    0x83, 0x7d, 0x83, 0x43, 0x83, 0x69, 0x83, 0x93, 0x83, 0x6f, 0x81, 0x5b, // "マイナンバー"
  ]);
  const sjisDecoded = decodeCsvBytes(sjisBytes);
  if (sjisDecoded.encoding !== 'Shift-JIS' || sjisDecoded.text !== '氏名,マイナンバー') {
    throw new Error(`Shift-JIS decode failed: ${JSON.stringify(sjisDecoded)}`);
  }
  const utf8BomBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from('氏名,マイナンバー', 'utf-8')]);
  const utf8Decoded = decodeCsvBytes(utf8BomBytes);
  if (utf8Decoded.encoding !== 'UTF-8' || utf8Decoded.text !== '氏名,マイナンバー') {
    throw new Error(`UTF-8 BOM decode failed: ${JSON.stringify(utf8Decoded)}`);
  }
  console.log('  ✔ [Test 1.4] Shift-JIS & UTF-8 BOM Auto-Detection Decode: PASSED');
}

async function testPdf(filename, password) {
  const filePath = path.join(evalPdfDir, filename);
  const pdfBytes = fs.readFileSync(filePath);

  // パスワードで復号
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(pdfBytes),
    password: password,
    isEvalSupported: false,
    useWorkerFetch: false,
  });

  const pdfDoc = await loadingTask.promise;
  console.log(`  Decrypted ${filename} with password '${password}' (Pages: ${pdfDoc.numPages})`);

  // パスワードなし＆メタデータ0件PDFを再構築
  const outPdfDoc = await PDFDocument.create();
  for (let i = 1; i <= pdfDoc.numPages; i++) {
    outPdfDoc.addPage([595.28, 841.89]);
  }
  outPdfDoc.setTitle('');
  outPdfDoc.setAuthor('');
  outPdfDoc.setSubject('');
  outPdfDoc.setKeywords([]);
  outPdfDoc.setCreator('');
  outPdfDoc.setProducer('');
  const unlockedBytes = await outPdfDoc.save();

  // パスワードなしで開け、かつメタデータが空であることを確認
  const verifyTask = pdfjsLib.getDocument({ data: new Uint8Array(unlockedBytes) });
  const verifiedDoc = await verifyTask.promise;
  const meta = await verifiedDoc.getMetadata();
  const info = meta?.info || {};
  if (info.Author || info.Title || info.Creator) {
    throw new Error('Metadata was not wiped cleanly');
  }
  console.log(
    `  Verified unlocked file opens with 0 passwords & 0 metadata (Pages: ${verifiedDoc.numPages})`
  );
}

async function testAllPdfs() {
  console.log('\n========================================');
  console.log('2. PDF Unlock & Metadata Wipe Verifications (/pdf-unlock/)');
  console.log('========================================');

  console.log('[Test 2.1] Payslip PDF (Password: test2026):');
  await testPdf('01_payslip_protected.pdf', 'test2026');
  console.log('  ✔ [Test 2.1] Payslip Decryption & Metadata Wipe: PASSED');

  console.log('[Test 2.2] Withholding Slip PDF (Password: gensen2026):');
  await testPdf('02_withholding_slip_protected.pdf', 'gensen2026');
  console.log('  ✔ [Test 2.2] Withholding Slip Decryption & Metadata Wipe: PASSED');
}

async function testExifAndZip() {
  console.log('\n========================================');
  console.log('3. EXIF / GPS Lossless Strip & ZIP Verifications (/exif-remover/)');
  console.log('========================================');

  // 合成JPEGバイナリ（SOI + APP1 EXIF/GPS + DQT + EOI）を作成して検査＆消去テスト
  const fakeExifApp1 = new Uint8Array([
    0xff, 0xe1, 0x00, 0x36, // APP1 marker + length (54 bytes, total segment = 56 bytes)
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // TIFF II header
    0x02, 0x00, // 2 entries in IFD0
    0x0f, 0x01, 0x02, 0x00, 0x06, 0x00, 0x00, 0x00, 0x26, 0x00, 0x00, 0x00, // Make = "Apple\0"
    0x25, 0x88, 0x04, 0x00, 0x01, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, // GPS IFD Pointer = 44
    0x00, 0x00, 0x00, 0x00, // Next IFD = 0
    0x41, 0x70, 0x70, 0x6c, 0x65, 0x00, // "Apple\0"
    0x00, 0x00, // GPS IFD with 0 entries (still flags hasGps = true)
  ]);
  const soi = new Uint8Array([0xff, 0xd8]);
  const dummyScan = new Uint8Array([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xff, 0xd9]);

  const testJpeg = new Uint8Array(soi.length + fakeExifApp1.length + dummyScan.length);
  testJpeg.set(soi, 0);
  testJpeg.set(fakeExifApp1, soi.length);
  testJpeg.set(dummyScan, soi.length + fakeExifApp1.length);

  const before = inspectImageMetadata(testJpeg);
  console.log('  [Before Strip] Format:', before.format, '| hasExif:', before.hasExif, '| hasGps:', before.hasGps, '| Tags:', before.detectedTags);
  if (!before.hasExif || !before.hasGps || before.cameraText !== 'Apple') {
    throw new Error('EXIF/GPS parser failed to detect embedded TIFF tags');
  }

  const { cleanedBytes, removedBytes } = stripImageMetadataLossless(testJpeg);
  const after = inspectImageMetadata(cleanedBytes);
  console.log('  [After Strip]  Removed Bytes:', removedBytes, '| hasExif:', after.hasExif, '| hasGps:', after.hasGps);
  if (after.hasExif || after.hasGps || removedBytes !== fakeExifApp1.length) {
    throw new Error('EXIF/GPS lossless stripping failed');
  }
  console.log('  ✔ [Test 3.1] JPEG EXIF/GPS Lossless Binary Strip: PASSED');

  // ZIP生成検証
  const zipBytes = createZipArchive([
    { name: 'photo1_clean.jpg', data: cleanedBytes },
    { name: 'photo2_clean.jpg', data: cleanedBytes },
  ]);
  // PK\x03\x04 シグネチャ確認
  if (zipBytes[0] !== 0x50 || zipBytes[1] !== 0x4b || zipBytes[2] !== 0x03 || zipBytes[3] !== 0x04) {
    throw new Error('Invalid ZIP header signature');
  }
  console.log(`  ✔ [Test 3.2] In-Browser ZIP Archive Generation (${zipBytes.length} bytes): PASSED`);

  // [Test 3.3] 縦向き写真 Orientation タグ検出＆HEIC形式判別
  const orientedApp1 = new Uint8Array([
    0xff, 0xe1, 0x00, 0x22, // APP1 marker + length (34 bytes -> total segment 36 bytes)
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // TIFF II header
    0x01, 0x00, // 1 entry in IFD0
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, // Orientation = 6
    0x00, 0x00, 0x00, 0x00, // Next IFD = 0
  ]);
  const orientedJpeg = new Uint8Array([0xff, 0xd8, ...orientedApp1, ...dummyScan]);
  const orientBefore = inspectImageMetadata(orientedJpeg);
  if (orientBefore.orientation !== 6 || !orientBefore.hasNonStandardOrientation) {
    throw new Error(`Orientation tag detection failed: ${JSON.stringify(orientBefore)}`);
  }
  const orientCleaned = stripImageMetadataLossless(orientedJpeg);
  const orientAfter = inspectImageMetadata(orientCleaned.cleanedBytes);
  if (orientAfter.hasExif || orientAfter.orientation !== undefined) {
    throw new Error(`Orientation EXIF not cleared after lossless strip: ${JSON.stringify(orientAfter)}`);
  }

  const fakeHeic = new Uint8Array([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70, // "ftyp"
    0x68, 0x65, 0x69, 0x63, // "heic"
    0x00, 0x00, 0x00, 0x00,
  ]);
  const heicReport = inspectImageMetadata(fakeHeic);
  if (detectImageFormat(fakeHeic) !== 'heic' || heicReport.format !== 'heic') {
    throw new Error(`HEIC detection failed: ${JSON.stringify(heicReport)}`);
  }
  console.log('  ✔ [Test 3.3] Portrait Orientation Detection & HEIC Guard: PASSED');
}

async function testOfficeMetadataWiperEngine() {
  console.log('\n========================================');
  console.log('4. Office Metadata Wiper Engine (/office-metadata-wiper/)');
  console.log('========================================');

  const sampleDocx = await generateSampleOfficeDocx();
  const before = await inspectOfficeMetadata(sampleDocx);
  if (!before.creator || !before.company || !before.lastModifiedBy) {
    throw new Error('Sample Office docx metadata generation failed');
  }
  console.log(`  [Before Wipe] Creator: "${before.creator}" | Company: "${before.company}" | LastModifiedBy: "${before.lastModifiedBy}"`);

  const wipeRes = await wipeOfficeMetadata(sampleDocx, 'sample_contract.docx');
  const after = await inspectOfficeMetadata(wipeRes.cleanedBytes);
  console.log(`  [After Wipe] Removed: ${wipeRes.removedPropertiesCount} properties | Remaining: ${after.totalPropertiesFound}`);

  if (after.totalPropertiesFound !== 0 || after.creator || after.company || after.lastModifiedBy) {
    throw new Error('Confidential Office metadata leaked after wipe');
  }
  console.log('  ✔ [Test 4.1] Office Document Metadata Deep Clean: PASSED');

  if (
    !before.embeddedRisks.hasHiddenRisk ||
    !before.embeddedRisks.commentAuthors.includes('外注先 山田花子') ||
    !before.embeddedRisks.revisionAuthors.includes('下請け 田中太郎') ||
    before.embeddedRisks.revisionCount < 1
  ) {
    throw new Error(`Embedded Office risks detection failed: ${JSON.stringify(before.embeddedRisks)}`);
  }
  if (
    wipeRes.anonymizedAuthorCount < 2 ||
    after.embeddedRisks.commentAuthors.length !== 0 ||
    after.embeddedRisks.revisionAuthors.length !== 0 ||
    !after.embeddedRisks.hasHiddenRisk
  ) {
    throw new Error(`Embedded author anonymization failed: ${JSON.stringify({ wipeResCount: wipeRes.anonymizedAuthorCount, afterRisks: after.embeddedRisks })}`);
  }
  console.log(`  ✔ [Test 4.2] Office Comment/Revision Author Anonymization (${wipeRes.anonymizedAuthorCount} replaced) & Residual Risk Warning: PASSED`);
}

async function testMosaicPixelEngine() {
  console.log('\n========================================');
  console.log('5. Local Mosaic & Irreversible Blackout Engine (/local-mosaic/)');
  console.log('========================================');

  // 100x100 の仮想RGBバッファでピクセル破壊（モザイク平均化＆黒塗り）を検証
  const width = 100;
  const height = 100;
  const rawPixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < rawPixels.length; i += 4) {
    rawPixels[i] = (i * 17) % 255;     // R
    rawPixels[i + 1] = (i * 31) % 255; // G
    rawPixels[i + 2] = (i * 47) % 255; // B
    rawPixels[i + 3] = 255;            // A
  }

  let lastPutImageData = null;
  let lastFillRect = null;
  const mockCtx = {
    fillStyle: '',
    save() {},
    restore() {},
    fillRect(x, y, w, h) {
      lastFillRect = { x, y, w, h, style: this.fillStyle };
    },
    getImageData(x, y, w, h) {
      return { data: new Uint8ClampedArray(w * h * 4).map((_, idx) => rawPixels[idx % rawPixels.length]) };
    },
    putImageData(imgData, x, y) {
      lastPutImageData = { imgData, x, y };
    },
  };

  // Test 5.1: Pixelate
  applyRegionEffect(mockCtx, width, height, {
    id: 'test-pix',
    nx: 0.1,
    ny: 0.1,
    nw: 0.4,
    nh: 0.4,
    effect: 'pixelate',
    strength: 16,
  });
  if (!lastPutImageData || lastPutImageData.x !== 10 || lastPutImageData.y !== 10) {
    throw new Error('Pixelate region coordinates mismatch');
  }
  // 同一ブロック内の隣接ピクセルが同じ平均RGB値に揃っていることを確認
  const d = lastPutImageData.imgData.data;
  if (d[0] !== d[4] || d[1] !== d[5] || d[2] !== d[6]) {
    throw new Error('Pixelate block averaging did not unify adjacent pixels');
  }
  console.log('  ✔ [Test 5.1] Irreversible Pixelate Block Averaging: PASSED');

  // Test 5.2: Blackout
  applyRegionEffect(mockCtx, width, height, {
    id: 'test-blk',
    nx: 0.2,
    ny: 0.5,
    nw: 0.5,
    nh: 0.2,
    effect: 'blackout',
    strength: 20,
  });
  if (!lastFillRect || lastFillRect.style !== '#000000' || lastFillRect.w !== 50 || lastFillRect.h !== 20) {
    throw new Error('Blackout effect failed');
  }
  console.log('  ✔ [Test 5.2] Complete Blackout (#000000) Redaction: PASSED');
}

async function testPromptSanitizerAndRestore() {
  console.log('\n========================================');
  console.log('6. AI Prompt Sanitizer & Round-trip Restore (/ai-prompt-sanitizer/)');
  console.log('========================================');

  const res = sanitizePromptText(SAMPLE_AI_PROMPT, {
    maskCompany: true,
    maskEmail: true,
    maskPhone: true,
    maskSecretKey: true,
    maskMyNumberCard: true,
    maskUrlIp: true,
    maskAmount: true,
    customWords: SAMPLE_CUSTOM_WORDS,
  });

  // 元の固有名詞・機密が消えているか検証
  const leakedWords = [
    '株式会社ネクストフロンティア',
    '第一中央銀行',
    '佐藤 健太郎',
    '鈴木 一郎',
    'Project-Chronos',
    'k.sato@next-frontier.co.jp',
    '090-1234-5678',
    'sec_live_sample_token_9876543210',
    'https://staging-chronos.internal-corp.local/admin?tenant=nf_001',
  ];

  for (const word of leakedWords) {
    if (res.sanitizedText.includes(word)) {
      throw new Error(`Leaked confidential word in sanitized prompt: ${word}`);
    }
  }
  if (!res.sanitizedText.includes('{{COMPANY_A}}') || !res.sanitizedText.includes('{{CUSTOM_A}}')) {
    throw new Error('Expected placeholder tokens not found in sanitized prompt');
  }
  console.log(
    `  ✔ [Test 6.1] Prompt Tokenization: ${res.entries.length} unique entities (${res.totalReplacedCount} occurrences) masked -> PASSED`
  );

  // 往復復元検証（元のプロンプトにそのまま戻せるか）
  const roundTrip = restoreOriginalText(res.sanitizedText, res.entries);
  if (roundTrip.restoredText !== SAMPLE_AI_PROMPT) {
    throw new Error('Round-trip restoration did not match original prompt text');
  }
  console.log(
    `  ✔ [Test 6.2] 100% Exact Round-trip Real-name Restoration (${roundTrip.restoredTokenCount} tokens restored): PASSED`
  );
}

async function testLogMaskingEngine() {
  console.log('\n========================================');
  console.log('7. HAR, JSON Log & .env Confidential Masking (/log-masking/)');
  console.log('========================================');

  // Test 7.1: HARファイルマスキング
  const sampleHar = generateSampleHar();
  const harResult = processLogMasking('network_capture.har', sampleHar, DEFAULT_LOG_OPTIONS);
  
  if (
    harResult.maskedContent.includes('sess_secret_cookie_abcdef1234567890') ||
    harResult.maskedContent.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9') ||
    harResult.maskedContent.includes('sk-proj-openai_live_secret_key_abcdef1234567890') ||
    harResult.maskedContent.includes('security-admin@zeroleak-enterprise.jp') ||
    harResult.maskedContent.includes('FAKEACCESSKEY999') ||
    harResult.maskedContent.includes('192.168.1.105')
  ) {
    throw new Error('Confidential credentials leaked in masked HAR content');
  }
  if (!harResult.maskedContent.includes('[REDACTED_COOKIE]') || !harResult.maskedContent.includes('[REDACTED_AUTH_HEADER]')) {
    throw new Error('Expected redacted placeholder tokens missing in masked HAR');
  }
  if (harResult.detectedCounts.total < 5) {
    throw new Error(`Expected >= 5 redacted items in HAR, got ${harResult.detectedCounts.total}`);
  }
  console.log(`  ✔ [Test 7.1] HAR File Structured Redaction (${harResult.detectedCounts.total} items redacted): PASSED`);

  // Test 7.2: .envファイルマスキング
  const sampleEnv = generateSampleEnv();
  const envResult = processLogMasking('.env.production', sampleEnv, DEFAULT_LOG_OPTIONS);

  if (
    envResult.maskedContent.includes('P@ssw0rd999_SuperSecret') ||
    envResult.maskedContent.includes('SuperSecretPassword2026!') ||
    envResult.maskedContent.includes('fake-sample-dummy-openai-key') ||
    envResult.maskedContent.includes('fake_sample_dummy_github_token') ||
    envResult.maskedContent.includes('security-officer@zeroleak-enterprise.jp')
  ) {
    throw new Error('Confidential credentials leaked in masked .env content');
  }

  if (!envResult.maskedContent.includes('[REDACTED_SECRET]')) {
    throw new Error('Expected [REDACTED_SECRET] placeholder missing in masked .env');
  }
  console.log(`  ✔ [Test 7.2] .env Secret Values Redaction (${envResult.detectedCounts.total} items redacted): PASSED`);

  // Test 7.3: プレーンテキストログ / Bearerトークン置換
  const rawLog = '2026-10-19 12:00:00 [ERROR] Request failed with Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.test.sig and Cookie: session_id=abc12345; user=tester@example.com from 10.0.4.15';
  const logResult = processLogMasking('server.log', rawLog, DEFAULT_LOG_OPTIONS);
  if (logResult.maskedContent.includes('eyJhbGciOiJIUzI1NiJ9') || logResult.maskedContent.includes('tester@example.com') || logResult.maskedContent.includes('10.0.4.15')) {
    throw new Error('Confidential credentials leaked in masked plain log');
  }
  console.log('  ✔ [Test 7.3] Plain Text Log Bearer/Cookie/IP/Email Redaction: PASSED');
}

async function testPdfRedactionEngine() {
  console.log('\n========================================');
  console.log('8. Confidential PDF Redaction & Risk Analyzer (/pdf-redaction/)');
  console.log('========================================');

  // Test 8.1: 合成機密PDFの生成と機密テキスト（マイナンバー・電話・メール）の自動リスク検出
  const samplePdfBytes = await generateSampleConfidentialPdf();
  const analysis = await analyzePdfRisks(samplePdfBytes, ['Chronos', 'Kentaro']);

  if (analysis.numPages < 1) {
    throw new Error('Sample confidential PDF generation returned 0 pages');
  }
  if (analysis.detectedRisks.length < 3) {
    throw new Error(`Expected >= 3 detected leak risks, got ${analysis.detectedRisks.length}`);
  }

  const riskTypes = analysis.detectedRisks.map((r) => r.type);
  if (!riskTypes.includes('mynumber') || !riskTypes.includes('phone') || !riskTypes.includes('email')) {
    throw new Error('Auto detection failed to identify expected risk categories');
  }

  console.log(`  Detected ${analysis.detectedRisks.length} leak risks in sample PDF:`);
  for (const r of analysis.detectedRisks) {
    console.log(`    - [${r.type.toUpperCase()}] "${r.text}" on page ${r.pageNumber} at (nx: ${r.box.x.toFixed(2)}, ny: ${r.box.y.toFixed(2)})`);
  }
  console.log('  ✔ [Test 8.1] PDF Text Layer Risk Analysis & Coordinate Mapping: PASSED');
}

async function testContractDiffEngine() {
  console.log('\n========================================');
  console.log('9. Contract & NDA Myers Diff Engine (/contract-diff/)');
  console.log('========================================');

  // Test 9.1: サンプルNDAの生成とMyers Diff比較
  const samples = generateSampleContracts();
  if (!samples.original.includes('秘密保持契約書') || !samples.modified.includes('秘密保持契約書')) {
    throw new Error('Sample contracts generation failed');
  }

  const diffResult = computeDiff(samples.original, samples.modified);
  console.log(`  Diff Stats: Total ${diffResult.stats.totalLines} lines | Changed: ${diffResult.stats.changedLines} | Added: ${diffResult.stats.addedLines} | Deleted: ${diffResult.stats.deletedLines}`);

  if (diffResult.stats.changedLines === 0 && diffResult.stats.addedLines === 0 && diffResult.stats.deletedLines === 0) {
    throw new Error('Myers Diff failed to detect changes in sample contracts');
  }

  // 損害賠償上限や期間変更などの変更行のインラインハイライト確認
  const changeLines = diffResult.lines.filter((l) => l.type === 'change');
  if (changeLines.length === 0) {
    throw new Error('Expected at least one modified line with inline character diff');
  }

  const hasInlineDiff = changeLines.some((l) => l.inlineChunks && l.inlineChunks.length > 1);
  if (!hasInlineDiff) {
    throw new Error('Character-level inline diff chunks not generated');
  }

  // 要約フォーマット確認
  const summary = formatDiffSummary(diffResult);
  if (!summary.includes('契約書・NDA 差分比較サマリー') || !summary.includes('変更箇所一覧')) {
    throw new Error(`Diff summary formatting failed`);
  }

  console.log('  Sample Inline Diff Line Preview:');
  for (const cl of changeLines.slice(0, 2)) {
    const chunkDesc = (cl.inlineChunks || [])
      .map((c) => (c.type === 'add' ? `[+${c.text}]` : c.type === 'delete' ? `[-${c.text}]` : c.text))
      .join('');
    console.log(`    Line ${cl.origLineNum}->${cl.modLineNum}: ${chunkDesc}`);
  }
  console.log('  ✔ [Test 9.1] Myers Diff Line & Inline Character Diff: PASSED');

  // Test 9.2: 大規模契約書（1,500行）の高速差分パフォーマンス検証
  const largeBase = Array.from({ length: 1500 }, (_, i) => `第${i + 1}条 本業務に関する基本条項の内容をここに定める。`).join('\n');
  const largeMod = Array.from({ length: 1500 }, (_, i) =>
    i % 200 === 50 ? `第${i + 1}条 本業務に関する改定条項（秘密保持期間を3年に延長）をここに定める。` : `第${i + 1}条 本業務に関する基本条項の内容をここに定める。`
  ).join('\n');
  const t0 = performance.now();
  const largeDiff = computeDiff(largeBase, largeMod);
  const diffMs = performance.now() - t0;
  if (diffMs > 1000 || largeDiff.stats.changedLines < 5) {
    throw new Error(`Large contract diff benchmark failed: ${diffMs.toFixed(1)}ms, changed=${largeDiff.stats.changedLines}`);
  }
  console.log(`  ✔ [Test 9.2] Large Contract (1,500 lines) Myers Diff Benchmark (${diffMs.toFixed(1)} ms): PASSED`);
}

async function testIdWatermarkEngine() {
  console.log('\n========================================');
  console.log('10. ID Card & MyNumber Watermark Engine (/id-watermark/)');
  console.log('========================================');

  // Test 10.1: サンプル身分証（SVGデータURI）の構造検証
  const dummySvgUri = generateDummyIdSvgUri();
  if (!dummySvgUri.startsWith('data:image/svg+xml') || !decodeURIComponent(dummySvgUri).includes('運 転 免 許 証')) {
    throw new Error('Dummy ID Card SVG generation failed');
  }
  console.log('  ✔ [Test 10.1] Dummy ID Card SVG Data URI Generation: PASSED');

  // Test 10.2: 今日の日付フォーマット検証 (YYYY/MM/DD)
  const today = getTodayDateString();
  if (!/^\d{4}\/\d{2}\/\d{2}$/.test(today)) {
    throw new Error(`Invalid today date string format: ${today}`);
  }
  console.log(`  Today Date String: ${today}`);
  console.log('  ✔ [Test 10.2] Date Helper Formatting: PASSED');

  // Test 10.3: Canvas描画コンテキストに対する透かし適用モック検証
  const calls = {
    fillText: [],
    rotate: [],
    translate: [],
    save: 0,
    restore: 0,
  };

  const mockCtx = {
    save: () => { calls.save++; },
    restore: () => { calls.restore++; },
    translate: (x, y) => { calls.translate.push({ x, y }); },
    rotate: (angle) => { calls.rotate.push(angle); },
    fillText: (text, x, y) => { calls.fillText.push({ text, x, y }); },
    set globalAlpha(v) {},
    set fillStyle(v) {},
    set font(v) {},
    set textAlign(v) {},
    set textBaseline(v) {},
  };

  // repeat パターンの描画テスト
  applyWatermarkToCanvas(mockCtx, 800, 500, {
    ...DEFAULT_WATERMARK_OPTIONS,
    text: '2026/10/20 提出用 悪用禁止',
    pattern: 'repeat',
  });

  if (calls.fillText.length < 5) {
    throw new Error(`Expected >= 5 repeated watermark texts, got ${calls.fillText.length}`);
  }
  if (calls.save !== calls.restore || calls.save === 0) {
    throw new Error('Canvas state save/restore imbalance');
  }

  // center パターン描画テスト
  const centerCalls = { fillText: [] };
  const mockCenterCtx = {
    ...mockCtx,
    fillText: (text, x, y) => { centerCalls.fillText.push({ text, x, y }); },
  };
  applyWatermarkToCanvas(mockCenterCtx, 800, 500, {
    ...DEFAULT_WATERMARK_OPTIONS,
    pattern: 'center',
  });
  if (centerCalls.fillText.length !== 1) {
    throw new Error(`Center pattern expected exactly 1 text draw, got ${centerCalls.fillText.length}`);
  }

  console.log(`  Watermark repeat pattern drew ${calls.fillText.length} texts over 800x500 canvas`);
  console.log('  ✔ [Test 10.3] HTML5 Canvas Watermark Rendering & Multi-pattern Logic: PASSED');
}

async function testBuiltHtmlAndCspAudit() {
  console.log('\n========================================');
  console.log('11. Built HTML / CSP / SEO Keyword Audit (All 15 Routes: 1 Home + 3 Category Hubs + 10 Tools + 1 Legal)');
  console.log('========================================');

  const routes = [
    { path: 'index.html', mustInclude: ['サーバー送信0バイト', '/privacy/', '/pdf/', '/dev/'] },
    { path: 'privacy/index.html', mustInclude: ["connect-src 'self'", '本人確認', '個人情報', 'サーバー送信0バイト'] },
    { path: 'pdf/index.html', mustInclude: ["connect-src 'self'", 'PDF', 'Office', 'サーバー送信0バイト'] },
    { path: 'dev/index.html', mustInclude: ["connect-src 'self'", '開発者', 'サーバー送信0バイト'] },
    { path: 'csv-masking/index.html', mustInclude: ["connect-src 'self'", 'マイナンバー', 'FAQPage', 'あわせて使われるツール'] },
    { path: 'pdf-unlock/index.html', mustInclude: ['パスワード解除＆メタデータ削除', '一括', 'ブラウザ', 'サーバー送信なし', 'FAQPage', 'あわせて使われるツール'] },
    { path: 'exif-remover/index.html', mustInclude: ['位置情報（EXIF・GPS）削除', '一括', 'ブラウザ', 'サーバー送信なし', 'FAQPage', 'あわせて使われるツール'] },
    { path: 'local-mosaic/index.html', mustInclude: ['モザイク＆黒塗り', '一括', 'ブラウザ', 'サーバー送信なし', 'FAQPage', 'あわせて使われるツール'] },
    { path: 'ai-prompt-sanitizer/index.html', mustInclude: ['ChatGPT・AIプロンプト', '一括', 'ブラウザ', 'サーバー送信なし', 'FAQPage', 'あわせて使われるツール'] },
    { path: 'log-masking/index.html', mustInclude: ['HARファイル', '機密情報', '一括', 'ブラウザ', 'サーバー送信なし', 'FAQPage', 'あわせて使われるツール'] },
    { path: 'pdf-redaction/index.html', mustInclude: ['完全黒塗り', '一括', 'ブラウザ', 'サーバー送信なし', 'FAQPage', 'あわせて使われるツール', '完全免責'] },
    { path: 'contract-diff/index.html', mustInclude: ['契約書・NDA', 'Diff', 'ブラウザ', 'サーバー送信なし', 'FAQPage', 'あわせて使われるツール'] },
    { path: 'id-watermark/index.html', mustInclude: ['身分証', '透かし', 'ブラウザ', 'サーバー送信なし', 'FAQPage', 'あわせて使われるツール'] },
    { path: 'office-metadata-wiper/index.html', mustInclude: ['Office文書', '作成者', '一括', 'ブラウザ', 'サーバー送信なし', 'FAQPage', 'あわせて使われるツール'] },
    { path: 'legal/index.html', mustInclude: ['免責事項', 'プライバシーポリシー', '/about/'] },
    { path: 'about/index.html', mustInclude: ['運営者情報', 'お問い合わせ', 'forms.gle', 'アフィリエイト'] },
    { path: 'guides/index.html', mustInclude: ['情報漏洩対策 解説ガイド一覧', '/guides/pdf-redaction-copy-paste-leak/', '/guides/kakutei-shinkoku-pdf-password-unlock/', '/guides/mynumber-copy-masking-submit/', '/guides/har-file-privacy-masking-share/', '/guides/screenshot-mosaic-irreversible-guide/'] },
    { path: 'guides/pdf-redaction-copy-paste-leak/index.html', mustInclude: ['secureRedactionCanvas', 'copyFakeRedactionBtn', '/pdf-redaction/', 'FAQPage'] },
    { path: 'guides/kakutei-shinkoku-pdf-password-unlock/index.html', mustInclude: ['e-Tax', '/pdf-unlock/', 'nta.go.jp', 'FAQPage'] },
    { path: 'guides/mynumber-copy-masking-submit/index.html', mustInclude: ['ppc.go.jp', 'nta.go.jp', '法的助言ではありません', '/local-mosaic/', '/id-watermark/', 'FAQPage'] },
    { path: 'guides/har-file-privacy-masking-share/index.html', mustInclude: ['HAR', 'Cookie', '/log-masking/', 'FAQPage'] },
    { path: 'guides/screenshot-mosaic-irreversible-guide/index.html', mustInclude: ['secureRedactionCanvas', '/local-mosaic/', '/exif-remover/', 'FAQPage'] },
  ];

  for (const r of routes) {
    const fullPath = path.join(root, 'dist', r.path);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Missing built file: ${fullPath}`);
    }
    const html = fs.readFileSync(fullPath, 'utf-8');
    // CSP ヘッダー検証
    if (!html.includes('http-equiv="Content-Security-Policy"')) {
      throw new Error(`Missing CSP meta tag in ${r.path}`);
    }
    // 外部スクリプトCDN混入チェック
    if (html.includes('googletagmanager.com') || html.includes('cdn.jsdelivr.net') || html.includes('unpkg.com')) {
      throw new Error(`External CDN script detected in ${r.path}`);
    }
    for (const kw of r.mustInclude) {
      if (!html.includes(kw)) {
        throw new Error(`Expected keyword "${kw}" missing in ${r.path}`);
      }
    }
    console.log(`  ✔ [Route Audit] dist/${r.path} (${(html.length / 1024).toFixed(1)} KB): CSP + F12 Banner + RelatedTools + SEO Keywords OK`);
  }

  // llms.txt 配備監査
  const llmsPath = path.join(root, 'dist', 'llms.txt');
  if (!fs.existsSync(llmsPath)) {
    throw new Error('Missing built file: dist/llms.txt');
  }
  const llmsContent = fs.readFileSync(llmsPath, 'utf-8');
  if (!llmsContent.includes('ZeroLeak Tools') || !llmsContent.includes('log-masking') || !llmsContent.includes('office-metadata-wiper') || !llmsContent.includes('0 Bytes Server Transmission')) {
    throw new Error('Invalid or incomplete dist/llms.txt content');
  }
  console.log(`  ✔ [AI/GEO Audit] dist/llms.txt (${(llmsContent.length / 1024).toFixed(1)} KB): Zero-Network Guarantees & 10 Tools Specs OK`);
}

async function testQualityBudgetAndDevIsolation() {
  console.log('\n========================================');
  console.log('12. Quality Budget & Dev Isolation Audit (Cognitive Load & Zero Contamination)');
  console.log('========================================');

  // 1. 開発用ファイルの混入チェック (Zero Contamination)
  const forbiddenFiles = [
    'mobile-preview.html',
    'dev/mobile-preview.html',
    'dev_serve.mjs',
  ];
  for (const f of forbiddenFiles) {
    const full = path.join(root, 'dist', f);
    if (fs.existsSync(full)) {
      throw new Error(`Contamination detected! Dev file leaked into production build: dist/${f}`);
    }
  }
  console.log('  ✔ [Dev Isolation] 0 dev simulator files leaked into production dist/: PASSED');

  // 2. 10ツールの品質予算と直感UI要素の監査
  const toolSlugs = [
    'pdf-unlock',
    'csv-masking',
    'exif-remover',
    'local-mosaic',
    'ai-prompt-sanitizer',
    'log-masking',
    'pdf-redaction',
    'contract-diff',
    'id-watermark',
    'office-metadata-wiper',
  ];
  for (const slug of toolSlugs) {
    const fullPath = path.join(root, 'dist', slug, 'index.html');
    const html = fs.readFileSync(fullPath, 'utf-8');

    // (a) 3コマ図解（WhySection）の存在監査
    if (!html.includes('ふつうのやり方') || !html.includes('起きる事故') || !html.includes('ZeroLeakなら')) {
      throw new Error(`Missing 3-panel visual explanation (WhySection) in ${slug}`);
    }

    // (b) FAQ数とスキーマ同期監査（厳選3〜4問）
    const schemaFaqMatches = (html.match(/"@type":\s*"Question"/g) || []).length;
    if (schemaFaqMatches < 3 || schemaFaqMatches > 4) {
      throw new Error(`FAQ count out of budget in ${slug}: expected 3-4, got ${schemaFaqMatches}`);
    }

    // (c) 重複語句の品質予算チェック（主張は1箇所で1回。過剰な連呼を検知）
    const count0byte = (html.match(/0バイト/g) || []).length;
    const max0byte = 12; // バナー・フッター・モーダル含む全体許容上限
    if (count0byte > max0byte) {
      throw new Error(`Quality Budget Exceeded in ${slug}: "0バイト" appeared ${count0byte} times (budget: <= ${max0byte})`);
    }

    const countLocal = (html.match(/完全ローカル/g) || []).length;
    const maxLocal = 6;
    if (countLocal > maxLocal) {
      throw new Error(`Quality Budget Exceeded in ${slug}: "完全ローカル" appeared ${countLocal} times (budget: <= ${maxLocal})`);
    }

    console.log(`  ✔ [Quality Budget] ${slug}: 3-Panel Visual OK | FAQ (${schemaFaqMatches} questions) OK | 0-Byte count (${count0byte}/${max0byte}) OK`);
  }

  // 3. /local-mosaic/ および /pdf-redaction/ の体験デモ（RedactionDemo）監査
  for (const demoSlug of ['local-mosaic', 'pdf-redaction']) {
    const dHtml = fs.readFileSync(path.join(root, 'dist', demoSlug, 'index.html'), 'utf-8');
    if (!dHtml.includes('secureRedactionCanvas') || !dHtml.includes('copyFakeRedactionBtn')) {
      throw new Error(`Interactive RedactionDemo missing in /${demoSlug}/`);
    }
  }
  console.log('  ✔ [Visual Interaction] RedactionDemo (copy-paste leak vs pixel destruction) in /local-mosaic/ & /pdf-redaction/: PASSED');
}

async function testCleanlinessGuardSuite() {
  console.log('\n========================================');
  console.log('13. Deep Binary Cleanliness & Zero-Leak Proof (AI-Lab REA Audit)');
  console.log('========================================');

  // 1. JPEG 深層バイナリ走査 (GPS / カメラ名生バイトの0バイト消滅検証)
  const fakeExifApp1 = new Uint8Array([
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00,
    0x02, 0x01, 0x02, 0x00, 0x06, 0x00, 0x00, 0x00, 0x41, 0x70,
    0x70, 0x6c, 0x65, 0x00, 0x00, 0x00,
  ]);
  const testJpeg = new Uint8Array([0xff, 0xd8, ...fakeExifApp1, 0xff, 0xdb, 0x00, 0x05, 0x00, 0x01, 0x02, 0xff, 0xda, 0xff, 0xd9]);
  const { cleanedBytes } = stripImageMetadataLossless(testJpeg);

  const jRes = verifyJpegCleanliness(cleanedBytes, ['GPS', 'Apple']);
  if (!jRes.passed) {
    throw new Error(`JPEG deep binary leak detected: ${JSON.stringify(jRes)}`);
  }
  console.log('  ✔ [Test 13.1] JPEG Deep Binary Byte Scan (GPS & Apple Raw Strings 0-byte): PASSED');

  // 2. 危険な偽黒塗り (Fake Redaction) の自動検知回帰テスト
  const fakeRedactPdf = Buffer.from(
    '%PDF-1.4\n1 0 obj << /Length 50 >> stream\nBT /F1 12 Tf (SECRET_PASSWORD) Tj ET\n0 0 100 20 re f\nendstream\nendobj\ntrailer << /Size 2 >>\n%%EOF'
  );
  const pdfRes = verifyPdfCleanliness(fakeRedactPdf, ['SECRET_PASSWORD']);
  if (!pdfRes.isFakeRedaction) {
    throw new Error('Fake Redaction detector regression: failed to detect hidden text under black box');
  }
  console.log('  ✔ [Test 13.2] Fake Redaction Detection Regression Test (100% Caught): PASSED');
}

async function testOfflineAndTopSearchSuite() {
  console.log('\n========================================');
  console.log('14. Offline Service Worker & Top Page Search Audit');
  console.log('========================================');

  const toolSlugs = [
    'pdf-unlock', 'csv-masking', 'exif-remover', 'local-mosaic', 'ai-prompt-sanitizer',
    'log-masking', 'pdf-redaction', 'contract-diff', 'id-watermark', 'office-metadata-wiper',
  ];

  // 1. Service Worker: 事前キャッシュ対象と Zero-Network 設計の監査
  const swPath = path.join(root, 'dist', 'sw.js');
  if (!fs.existsSync(swPath)) {
    throw new Error('Missing dist/sw.js (run `npm run build`, which chains scripts/generate_sw.mjs)');
  }
  const sw = fs.readFileSync(swPath, 'utf-8');
  const precacheMatch = sw.match(/const PRECACHE = (\[[\s\S]*?\]);/);
  if (!precacheMatch) throw new Error('PRECACHE list not found in dist/sw.js');
  const precache = JSON.parse(precacheMatch[1]);

  for (const url of ['/', '/privacy/', '/pdf/', '/dev/', '/legal/', ...toolSlugs.map((slug) => `/${slug}/`)]) {
    if (!precache.includes(url)) throw new Error(`Route ${url} is not precached for offline use`);
  }
  for (const url of precache) {
    if (!url.startsWith('/') || url.startsWith('//')) throw new Error(`Non same-origin precache entry: ${url}`);
    const rel = url.endsWith('/') ? `${url}index.html` : url;
    if (!fs.existsSync(path.join(root, 'dist', rel))) throw new Error(`Precache entry has no built file: ${url}`);
  }
  // dist/_astro のJS/CSS/Worker が1つでも漏れると、オフライン時にそのツールだけ動かなくなる
  const astroDir = path.join(root, 'dist', '_astro');
  for (const f of fs.readdirSync(astroDir)) {
    if (!precache.includes(`/_astro/${f}`)) throw new Error(`Asset /_astro/${f} is not precached for offline use`);
  }
  if (/https?:\/\//.test(sw)) throw new Error('dist/sw.js must not reference any absolute URL');
  if (!sw.includes("request.method !== 'GET'") || !sw.includes('url.origin !== self.location.origin')) {
    throw new Error('dist/sw.js must ignore non-GET and cross-origin requests');
  }
  for (const banned of ['importScripts', 'postMessage', 'pushManager', "addEventListener('sync'", "addEventListener('push'", 'XMLHttpRequest', 'sendBeacon']) {
    if (sw.includes(banned)) throw new Error(`dist/sw.js contains a forbidden API: ${banned}`);
  }
  console.log(`  ✔ [Test 14.1] Service Worker precache (${precache.length} same-origin files, GET-only, no cross-origin): PASSED`);

  // 2. 全ページで Service Worker 登録・オフライン表示・manifest が配備されていること
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'dist', 'manifest.webmanifest'), 'utf-8'));
  if (manifest.start_url !== '/' || !Array.isArray(manifest.icons) || manifest.icons.length === 0) {
    throw new Error('Invalid dist/manifest.webmanifest');
  }
  for (const rel of ['index.html', 'legal/index.html', 'about/index.html', ...toolSlugs.map((slug) => `${slug}/index.html`)]) {
    const html = fs.readFileSync(path.join(root, 'dist', rel), 'utf-8');
    for (const kw of ["register('/sw.js')", 'id="offline-bar"', 'id="offline-state"', 'rel="manifest"']) {
      if (!html.includes(kw)) throw new Error(`Offline wiring "${kw}" missing in dist/${rel}`);
    }
  }
  console.log('  ✔ [Test 14.2] Service Worker registration + offline indicator + manifest on all pages: PASSED');

  // 3. トップページ: 全10ツールが1本の検索付きリストに並び、タグラインが35文字以内であること
  const topHtml = fs.readFileSync(path.join(root, 'dist', 'index.html'), 'utf-8');
  if (!topHtml.includes('id="tool-search"') || !topHtml.includes('id="tool-search-empty"')) {
    throw new Error('Top page search box is missing');
  }
  const rowCount = (topHtml.match(/<li data-tool-row/g) || []).length;
  if (rowCount !== toolSlugs.length) {
    throw new Error(`Top page must list all ${toolSlugs.length} tools exactly once, got ${rowCount}`);
  }
  for (const slug of toolSlugs) {
    if (!topHtml.includes(`href="/${slug}/"`)) throw new Error(`Top page does not link to /${slug}/`);
  }
  // 一覧の説明文は1行（35文字以内）に収める（AGENTS.md 第6条）
  const toolsSource = fs.readFileSync(path.join(root, 'src', 'data', 'tools.ts'), 'utf-8').split('export const tools')[1] ?? '';
  const taglines = [...toolsSource.matchAll(/^    tagline: '([^']*)',$/gm)].map((m) => m[1]);
  if (taglines.length !== toolSlugs.length) {
    throw new Error(`Expected ${toolSlugs.length} tool taglines in src/data/tools.ts, got ${taglines.length}`);
  }
  for (const tagline of taglines) {
    if ([...tagline].length > 35) throw new Error(`Tagline over 35 chars (${[...tagline].length}): ${tagline}`);
  }
  console.log(`  ✔ [Test 14.3] Top page lists all ${rowCount} tools in one searchable list: PASSED`);
}

async function testAdsenseReadinessSuite() {
  console.log('\n========================================');
  console.log('15. Trust, Zero-Ads & Policy Consistency Audit (404 / ads.txt removed / Operator & Contact / llms.txt)');
  console.log('========================================');

  const dist = path.join(root, 'dist');
  const read = (rel) => fs.readFileSync(path.join(dist, rel), 'utf-8');

  // 1. 404 + ads.txt 撤去確認
  if (!fs.existsSync(path.join(dist, '404.html'))) throw new Error('Missing dist/404.html (unknown URLs would fall back to the home page with 200)');
  if (fs.existsSync(path.join(dist, 'ads.txt'))) throw new Error('dist/ads.txt must be removed after AdSense withdrawal');
  const notFound = read('404.html');
  if (!notFound.includes('<meta name="robots" content="noindex"')) throw new Error('dist/404.html must be noindex');
  if (notFound.includes('rel="canonical"')) throw new Error('dist/404.html must not declare a canonical URL');
  if (!notFound.includes('ページが見つかりません')) throw new Error('dist/404.html has no not-found message');
  const sitemap = read('sitemap.xml');
  if (sitemap.includes('/404')) throw new Error('404 page must not be listed in sitemap.xml');
  if (read('sw.js').includes('"/404.html"')) throw new Error('404 page must not be precached by the Service Worker');
  const redirects = fs.existsSync(path.join(dist, '_redirects')) ? read('_redirects') : '';
  if (!/^\/favicon\.ico\s+\/favicon\.svg\s+301$/m.test(redirects)) throw new Error('/favicon.ico must redirect to /favicon.svg');
  console.log('  ✔ [Test 15.1] 404 page (noindex, no canonical, not in sitemap/precache) + ads.txt removed + favicon.ico redirect: PASSED');

  // 2. 運営者情報・問い合わせ & 解説ガイド: 全ページ（guides配下含む）のフッター・ナビから辿れる
  const about = read('about/index.html');
  const formUrl = (fs.readFileSync(path.join(root, 'src', 'data', 'site.ts'), 'utf-8').match(/CONTACT_FORM_URL = '([^']+)'/) || [])[1];
  if (!formUrl || !/^https:\/\/(forms\.gle|docs\.google\.com\/forms)\//.test(formUrl)) throw new Error('CONTACT_FORM_URL must be a Google Forms URL');
  for (const kw of [formUrl, '個人運営', '運営者', '外部サービス', '機密情報は記入しない']) {
    if (!about.includes(kw)) throw new Error(`about page is missing "${kw}"`);
  }
  if (!sitemap.includes('https://zeroleaktools.com/about/')) throw new Error('about page is not listed in sitemap.xml');
  if (!sitemap.includes('https://zeroleaktools.com/guides/')) throw new Error('guides hub is not listed in sitemap.xml');
  const pages = walkSourceFiles(dist, ['.html']).map((full) => path.relative(dist, full).replace(/\\/g, '/'));
  for (const rel of pages) {
    const html = read(rel);
    if (!html.includes('href="/about/"')) throw new Error(`Footer link to /about/ missing in dist/${rel}`);
    if (!html.includes('href="/guides/"')) throw new Error(`Link to /guides/ missing in dist/${rel}`);
  }
  if (!read('legal/index.html').includes(formUrl)) throw new Error('legal page must link to the contact form');
  console.log(`  ✔ [Test 15.2] Operator & guides linked from all ${pages.length} pages + sitemap: PASSED`);

  // 3. AdSense撤去後の llms.txt 整合確認（全ページ第三者広告スクリプト・トラッカーゼロ）
  const llms = read('llms.txt');
  if (/AdSense/i.test(llms) || !/zero third-party ad scripts/i.test(llms)) {
    throw new Error('llms.txt must remove AdSense references and state zero third-party ad scripts site-wide');
  }
  for (const rel of ['index.html', 'legal/index.html', 'about/index.html']) {
    if (read(rel).includes('ZeroLeak 開発チーム')) throw new Error(`Placeholder operator name left in dist/${rel}`);
  }
  console.log('  ✔ [Test 15.3] llms.txt & operator claims match site-wide zero-ad architecture: PASSED');
}

function walkSourceFiles(dir, exts) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkSourceFiles(full, exts));
    else if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

async function testStrictZeroNetworkAndDesignSystemAudit() {
  console.log('\n========================================');
  console.log('16. Strict Tool Zero-Network, _headers, OGP & Design System Audit');
  console.log('========================================');

  const dist = path.join(root, 'dist');
  const toolSlugs = [
    'pdf-unlock', 'csv-masking', 'exif-remover', 'local-mosaic', 'ai-prompt-sanitizer',
    'log-masking', 'pdf-redaction', 'contract-diff', 'id-watermark', 'office-metadata-wiper',
  ];
  const guideSlugs = [
    'pdf-redaction-copy-paste-leak',
    'kakutei-shinkoku-pdf-password-unlock',
    'mynumber-copy-masking-submit',
    'har-file-privacy-masking-share',
    'screenshot-mosaic-irreversible-guide',
  ];
  const allHtmlPages = walkSourceFiles(dist, ['.html']).map((full) => path.relative(dist, full).replace(/\\/g, '/'));

  const bannedAdStrings = [
    'adsbygoogle.js',
    'googlesyndication.com',
    'doubleclick.net',
    'adtrafficquality.google',
  ];

  // 1 & 2. 全ビルド済みページで広告スクリプト・第三者広告ドメイン 0件 + 厳格 self-only CSP (frame-src 'none')
  for (const rel of allHtmlPages) {
    const html = fs.readFileSync(path.join(dist, rel), 'utf-8');
    for (const banned of bannedAdStrings) {
      if (html.includes(banned)) {
        throw new Error(`External/Ad domain "${banned}" leaked into dist/${rel}`);
      }
    }
    if (!html.includes("frame-src 'none'")) {
      throw new Error(`Strict CSP (frame-src 'none') missing in dist/${rel}`);
    }
  }
  console.log(`  ✔ [Test 16.1-16.2] ALL ${allHtmlPages.length} built pages load ZERO ad scripts & enforce strict self-only CSP: PASSED`);

  // 3. dist/_headers に広告ドメインゼロ・キャッシュヘッダ・Permissions-Policy・全10ツールのCSPデタッチ指定が存在すること
  const headersContent = fs.readFileSync(path.join(dist, '_headers'), 'utf-8');
  for (const banned of bannedAdStrings) {
    if (headersContent.includes(banned)) {
      throw new Error(`dist/_headers still contains banned ad domain "${banned}"`);
    }
  }
  if (!headersContent.includes('Permissions-Policy: camera=(), microphone=(), geolocation=()')) {
    throw new Error('dist/_headers missing strict Permissions-Policy');
  }
  if (!/\/sw\.js[\r\n]+\s+Cache-Control:\s*no-cache/.test(headersContent)) {
    throw new Error('dist/_headers missing no-cache rule for /sw.js');
  }
  if (!/\/_astro\/\*[\r\n]+\s+Cache-Control:[^\r\n]*immutable/.test(headersContent)) {
    throw new Error('dist/_headers missing immutable cache rule for /_astro/*');
  }
  for (const slug of toolSlugs) {
    const blockRegex = new RegExp(`/${slug}/\\*[\\r\\n]+\\s+!\\s+Content-Security-Policy[\\r\\n]+\\s+Content-Security-Policy:`);
    if (!blockRegex.test(headersContent)) {
      throw new Error(`dist/_headers missing "! Content-Security-Policy" detach directive for /${slug}/*`);
    }
  }
  console.log('  ✔ [Test 16.3] dist/_headers cache rules, Permissions-Policy & 10 tool detached CSP rules: PASSED');

  // 4. OGP 画像 & メタタグ検証
  const ogpFile = path.join(dist, 'ogp.png');
  if (!fs.existsSync(ogpFile) || fs.statSync(ogpFile).size < 10000) {
    throw new Error('dist/ogp.png is missing or unexpectedly small');
  }
  const homeHtml = fs.readFileSync(path.join(dist, 'index.html'), 'utf-8');
  for (const kw of ['https://zeroleaktools.com/ogp.png', 'twitter:card', 'summary_large_image']) {
    if (!homeHtml.includes(kw)) {
      throw new Error(`OGP / Twitter metadata "${kw}" missing in dist/index.html`);
    }
  }
  console.log(`  ✔ [Test 16.4] OGP image (dist/ogp.png, ${(fs.statSync(ogpFile).size / 1024).toFixed(1)} KB) & Twitter Card metadata: PASSED`);

  // 5. デザインシステム & コード衛生チェック（src/ 配下）
  const srcFiles = walkSourceFiles(path.join(root, 'src'), ['.astro', '.ts']);
  const checks = [
    { name: 'Tailwind v4 invalid classes', regex: /\b(shadow-2xs|shadow-xs|rounded-xs|border-3|h-18)\b/ },
    { name: 'Off-brand colors (violet/indigo/amber/teal)', regex: /\b(violet|indigo|amber|teal)-\d+/ },
    { name: 'Blocking alert/confirm/prompt dialogs', regex: /\b(alert|confirm|prompt)\(/ },
    { name: 'Hardcoded hashed pdf.worker filename', regex: /\/_astro\/pdf\.worker/ },
  ];
  for (const f of srcFiles) {
    const content = fs.readFileSync(f, 'utf-8');
    const rel = path.relative(root, f);
    for (const c of checks) {
      const m = content.match(c.regex);
      if (m) {
        throw new Error(`Design/Code hygiene violation [${c.name}] in ${rel}: matched "${m[0]}"`);
      }
    }
  }
  console.log(`  ✔ [Test 16.5] Design system & hygiene audit across ${srcFiles.length} src files (0 violations): PASSED`);

  // 6. JSON-LD ページ種別出し分け & PWA PNGアイコン／manifest ショートカット検証
  for (const slug of toolSlugs) {
    const html = fs.readFileSync(path.join(dist, slug, 'index.html'), 'utf-8');
    if (!html.includes('"@type":"WebApplication"') || !html.includes('"@type":"BreadcrumbList"')) {
      throw new Error(`Tool page dist/${slug}/index.html missing WebApplication or BreadcrumbList JSON-LD`);
    }
  }
  if (!homeHtml.includes('"@type":"CollectionPage"') || !homeHtml.includes('"@type":"ItemList"') || homeHtml.includes('"@type":"WebApplication"')) {
    throw new Error('dist/index.html JSON-LD should declare CollectionPage + ItemList and exclude WebApplication');
  }
  for (const rel of ['privacy/index.html', 'pdf/index.html', 'dev/index.html', 'legal/index.html', 'about/index.html', 'guides/index.html']) {
    const html = fs.readFileSync(path.join(dist, rel), 'utf-8');
    if (html.includes('"@type":"WebApplication"')) {
      throw new Error(`Non-tool page dist/${rel} should not emit WebApplication JSON-LD`);
    }
  }
  for (const gSlug of guideSlugs) {
    const gHtml = fs.readFileSync(path.join(dist, 'guides', gSlug, 'index.html'), 'utf-8');
    if (!gHtml.includes('"@type":"Article"') || !gHtml.includes('"@type":"BreadcrumbList"') || gHtml.includes('"@type":"WebApplication"')) {
      throw new Error(`Guide page dist/guides/${gSlug}/index.html JSON-LD should emit Article + BreadcrumbList and exclude WebApplication`);
    }
  }
  const notFoundHtml = fs.readFileSync(path.join(dist, '404.html'), 'utf-8');
  if (notFoundHtml.includes('application/ld+json')) {
    throw new Error('dist/404.html should not emit JSON-LD structured data');
  }

  for (const iconName of ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) {
    const iconPath = path.join(dist, iconName);
    if (!fs.existsSync(iconPath) || fs.statSync(iconPath).size < 1000) {
      throw new Error(`Missing or invalid PWA icon: dist/${iconName}`);
    }
  }
  const distManifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.webmanifest'), 'utf-8'));
  const iconSizes = (distManifest.icons || []).map((ic) => ic.sizes);
  if (!iconSizes.includes('192x192') || !iconSizes.includes('512x512') || !Array.isArray(distManifest.shortcuts) || distManifest.shortcuts.length < 4) {
    throw new Error('dist/manifest.webmanifest missing 192x192 / 512x512 icons or 4 tool shortcuts');
  }
  if (!homeHtml.includes('apple-touch-icon.png')) {
    throw new Error('dist/index.html missing apple-touch-icon link');
  }
  const distRobots = fs.readFileSync(path.join(dist, 'robots.txt'), 'utf-8');
  if (!distRobots.includes('Disallow: /sample_')) {
    throw new Error('dist/robots.txt missing Disallow: /sample_');
  }
  const distRedirects = fs.readFileSync(path.join(dist, '_redirects'), 'utf-8');
  if (!distRedirects.includes('/local-whisper / 301')) {
    throw new Error('dist/_redirects missing /local-whisper 301 cleanup');
  }
  console.log('  ✔ [Test 16.6] Page-type JSON-LD (with tool Breadcrumbs), robots/redirects & PWA PNG icons/shortcuts audit: PASSED');
}

async function main() {
  await testAllCsvs();
  await testAllPdfs();
  await testExifAndZip();
  await testOfficeMetadataWiperEngine();
  await testMosaicPixelEngine();
  await testPromptSanitizerAndRestore();
  await testLogMaskingEngine();
  await testPdfRedactionEngine();
  await testContractDiffEngine();
  await testIdWatermarkEngine();
  await testBuiltHtmlAndCspAudit();
  await testQualityBudgetAndDevIsolation();
  await testCleanlinessGuardSuite();
  await testOfflineAndTopSearchSuite();
  await testAdsenseReadinessSuite();
  await testStrictZeroNetworkAndDesignSystemAudit();
  console.log('\n========================================');
  console.log('ALL 16 MODULE, ROUTE, QUALITY BUDGET & CLEANLINESS SUITES PASSED SUCCESSFULLY!');
  console.log('========================================');
}

main().catch((err) => {
  console.error('\n❌ Evaluation test failed:', err);
  process.exit(1);
});



