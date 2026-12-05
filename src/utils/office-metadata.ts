// Office文書（Excel .xlsx / Word .docx / PowerPoint .pptx）の
// 作成者・最終保存者・会社名・コメント履歴等の機密メタデータ完全消去エンジン
// 外部通信0バイト・純粋クライアントサイド処理（JSZip使用）
import JSZip from 'jszip';

export interface OfficeEmbeddedRisks {
  commentAuthors: string[];
  commentFiles: string[];
  revisionAuthors: string[];
  revisionCount: number;
  speakerNotesFiles: string[];
  hasHiddenRisk: boolean;
}

export interface OfficeMetadata {
  creator?: string;
  lastModifiedBy?: string;
  company?: string;
  manager?: string;
  title?: string;
  subject?: string;
  description?: string;
  keywords?: string;
  created?: string;
  modified?: string;
  revision?: string;
  application?: string;
  totalPropertiesFound: number;
  embeddedRisks: OfficeEmbeddedRisks;
}

export interface OfficeWipeOptions {
  anonymizeAuthors?: boolean;
}

export interface OfficeWipeResult {
  cleanedBytes: Uint8Array;
  detectedMetadata: OfficeMetadata;
  removedPropertiesCount: number;
  anonymizedAuthorCount: number;
  anonymizeAuthorsApplied: boolean;
  filename: string;
  format: 'xlsx' | 'docx' | 'pptx';
  cleanedFileSize: number;
  originalFileSize: number;
}

function unescapeXml(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

async function inspectEmbeddedRisks(zip: JSZip): Promise<OfficeEmbeddedRisks> {
  const commentAuthorSet = new Set<string>();
  const revisionAuthorSet = new Set<string>();
  const commentFiles: string[] = [];
  const speakerNotesFiles: string[] = [];
  let revisionCount = 0;

  const pushAuthor = (target: Set<string>, raw: string) => {
    const val = unescapeXml(raw).trim();
    if (val && val !== 'Author') {
      target.add(val);
    }
  };

  for (const [entryPath, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;

    if (/^word\/comments(?:Extended|Ids|Extensible)?\.xml$/i.test(entryPath)) {
      commentFiles.push(entryPath);
      const xml = await entry.async('text');
      for (const m of xml.matchAll(/\bw:author="([^"]+)"/gi)) {
        pushAuthor(commentAuthorSet, m[1]);
      }
    } else if (/^word\/people\.xml$/i.test(entryPath)) {
      const xml = await entry.async('text');
      for (const m of xml.matchAll(/\bw:author="([^"]+)"/gi)) {
        pushAuthor(commentAuthorSet, m[1]);
      }
    } else if (/^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/i.test(entryPath)) {
      const xml = await entry.async('text');
      const revTags = xml.matchAll(
        /<w:(?:ins|del|moveFrom|moveTo|rPrChange|pPrChange|sectPrChange|tblPrChange)\b[^>]*>/gi
      );
      for (const tagMatch of revTags) {
        revisionCount++;
        const authorMatch = tagMatch[0].match(/\bw:author="([^"]+)"/i);
        if (authorMatch) {
          pushAuthor(revisionAuthorSet, authorMatch[1]);
        }
      }
    } else if (/^xl\/(?:comments\d*\.xml|threadedComments\/[^/]+\.xml)$/i.test(entryPath)) {
      commentFiles.push(entryPath);
      const xml = await entry.async('text');
      for (const m of xml.matchAll(/<author>([^<]+)<\/author>/gi)) {
        pushAuthor(commentAuthorSet, m[1]);
      }
    } else if (/^xl\/persons\/person\.xml$/i.test(entryPath)) {
      const xml = await entry.async('text');
      for (const m of xml.matchAll(/\bdisplayName="([^"]+)"/gi)) {
        pushAuthor(commentAuthorSet, m[1]);
      }
    } else if (/^ppt\/comments\/[^/]+\.xml$/i.test(entryPath)) {
      commentFiles.push(entryPath);
    } else if (/^ppt\/authors\.xml$/i.test(entryPath)) {
      const xml = await entry.async('text');
      for (const m of xml.matchAll(/\bname="([^"]+)"/gi)) {
        pushAuthor(commentAuthorSet, m[1]);
      }
    } else if (/^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(entryPath)) {
      const xml = await entry.async('text');
      let hasNoteText = false;
      for (const m of xml.matchAll(/<a:t(?:\s+[^>]*)?>([\s\S]*?)<\/a:t>/gi)) {
        const text = unescapeXml(m[1]).trim();
        if (text && !/^\d+$/.test(text)) {
          hasNoteText = true;
          break;
        }
      }
      if (hasNoteText) {
        speakerNotesFiles.push(entryPath);
      }
    }
  }

  const commentAuthors = Array.from(commentAuthorSet);
  const revisionAuthors = Array.from(revisionAuthorSet);
  const hasHiddenRisk =
    commentFiles.length > 0 ||
    commentAuthors.length > 0 ||
    revisionCount > 0 ||
    speakerNotesFiles.length > 0;

  return {
    commentAuthors,
    commentFiles,
    revisionAuthors,
    revisionCount,
    speakerNotesFiles,
    hasHiddenRisk,
  };
}

/**
 * XMLテキストから特定タグの内容を抽出
 */
function extractTagContent(xml: string, tagName: string): string | undefined {
  // 名前空間プレフィックスがあってもなくてもマッチ（例: <dc:creator> または <creator>）
  const escaped = tagName.replace(':', '\\:');
  const regex = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${escaped}(?:\\s+[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${escaped}>`, 'i');
  const match = xml.match(regex);
  if (match && match[1]) {
    const val = match[1].trim();
    return val.length > 0 ? val : undefined;
  }
  return undefined;
}

/**
 * XMLテキストから指定タグを削除（または空要素化）
 */
function removeTag(xml: string, tagName: string): { updatedXml: string; removed: boolean } {
  const escaped = tagName.replace(':', '\\:');
  const regex = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${escaped}(?:\\s+[^>]*)?>[\\s\\S]*?<\\/(?:[a-zA-Z0-9_-]+:)?${escaped}>`, 'gi');
  const hasMatch = regex.test(xml);
  const updatedXml = xml.replace(regex, '');
  return { updatedXml, removed: hasMatch };
}

/**
 * ファイル名からOffice形式を判定
 */
export function detectOfficeFormat(filename: string): 'xlsx' | 'docx' | 'pptx' {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm') || lower.endsWith('.xltx')) return 'xlsx';
  if (lower.endsWith('.pptx') || lower.endsWith('.potx')) return 'pptx';
  return 'docx';
}

/**
 * Office文書（ZIP）内のメタデータを解析・抽出
 */
export async function inspectOfficeMetadata(fileBytes: Uint8Array | ArrayBuffer): Promise<OfficeMetadata> {
  const zip = await JSZip.loadAsync(fileBytes);
  const embeddedRisks = await inspectEmbeddedRisks(zip);
  const meta: OfficeMetadata = {
    totalPropertiesFound: 0,
    embeddedRisks,
  };

  // 1. docProps/core.xml の走査
  const coreFile = zip.file('docProps/core.xml');
  if (coreFile) {
    const coreXml = await coreFile.async('text');
    meta.creator = extractTagContent(coreXml, 'creator');
    meta.lastModifiedBy = extractTagContent(coreXml, 'lastModifiedBy');
    meta.title = extractTagContent(coreXml, 'title');
    meta.subject = extractTagContent(coreXml, 'subject');
    meta.description = extractTagContent(coreXml, 'description');
    meta.keywords = extractTagContent(coreXml, 'keywords');
    meta.created = extractTagContent(coreXml, 'created');
    meta.modified = extractTagContent(coreXml, 'modified');
    meta.revision = extractTagContent(coreXml, 'revision');
  }

  // 2. docProps/app.xml の走査
  const appFile = zip.file('docProps/app.xml');
  if (appFile) {
    const appXml = await appFile.async('text');
    meta.company = extractTagContent(appXml, 'Company');
    meta.manager = extractTagContent(appXml, 'Manager');
    meta.application = extractTagContent(appXml, 'Application');
  }

  // 検出件数をカウント
  let count = 0;
  if (meta.creator) count++;
  if (meta.lastModifiedBy) count++;
  if (meta.company) count++;
  if (meta.manager) count++;
  if (meta.title) count++;
  if (meta.subject) count++;
  if (meta.description) count++;
  if (meta.keywords) count++;
  if (meta.created) count++;
  if (meta.modified) count++;
  if (meta.revision) count++;

  meta.totalPropertiesFound = count;
  return meta;
}

/**
 * Office文書から機密メタデータを完全消去し、安全なファイルを再生成
 */
export async function wipeOfficeMetadata(
  fileBytes: Uint8Array | ArrayBuffer,
  filename: string,
  options: OfficeWipeOptions = {}
): Promise<OfficeWipeResult> {
  const anonymizeAuthors = options.anonymizeAuthors !== false;
  const originalSize = fileBytes instanceof Uint8Array ? fileBytes.byteLength : fileBytes.byteLength;
  const zip = await JSZip.loadAsync(fileBytes);
  const detectedMetadata = await inspectOfficeMetadata(fileBytes);
  let removedCount = 0;
  let anonymizedAuthorCount = 0;

  // 1. docProps/core.xml のクリーンアップ
  const coreFile = zip.file('docProps/core.xml');
  if (coreFile) {
    let coreXml = await coreFile.async('text');
    const tagsToRemove = [
      'creator',
      'lastModifiedBy',
      'title',
      'subject',
      'description',
      'keywords',
      'category',
      'created',
      'modified',
      'revision',
    ];

    for (const tag of tagsToRemove) {
      const res = removeTag(coreXml, tag);
      if (res.removed) {
        coreXml = res.updatedXml;
        removedCount++;
      }
    }

    zip.file('docProps/core.xml', coreXml);
  }

  // 2. docProps/app.xml のクリーンアップ
  const appFile = zip.file('docProps/app.xml');
  if (appFile) {
    let appXml = await appFile.async('text');
    const appTagsToRemove = ['Company', 'Manager', 'Template'];
    for (const tag of appTagsToRemove) {
      const res = removeTag(appXml, tag);
      if (res.removed) {
        appXml = res.updatedXml;
        removedCount++;
      }
    }
    // TotalTime は "0" にリセット
    appXml = appXml.replace(/<TotalTime[^>]*>[\s\S]*?<\/TotalTime>/gi, '<TotalTime>0</TotalTime>');

    zip.file('docProps/app.xml', appXml);
  }

  // 3. docProps/custom.xml のクリーンアップ（存在する場合）
  const customFile = zip.file('docProps/custom.xml');
  if (customFile) {
    const cleanCustomXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"></Properties>';
    zip.file('docProps/custom.xml', cleanCustomXml);
    removedCount++;
  }

  // 4. コメント・変更履歴等の作成者実名の匿名化（構造保持）
  if (anonymizeAuthors) {
    for (const [entryPath, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;

      if (
        /^word\/(?:comments(?:Extended|Ids|Extensible)?|people|document|header\d*|footer\d*|footnotes|endnotes)\.xml$/i.test(
          entryPath
        )
      ) {
        let xml = await entry.async('text');
        let changed = false;

        xml = xml.replace(/\bw:author="([^"]*)"/gi, (_m, val: string) => {
          if (val && val !== 'Author') {
            anonymizedAuthorCount++;
            changed = true;
            return 'w:author="Author"';
          }
          return _m;
        });

        xml = xml.replace(/\bw:initials="([^"]*)"/gi, (_m, val: string) => {
          if (val) {
            changed = true;
            return 'w:initials=""';
          }
          return _m;
        });

        xml = xml.replace(
          /<w:(?:comment|ins|del|moveFrom|moveTo|rPrChange|pPrChange|sectPrChange|tblPrChange)\b[^>]*>/gi,
          (tag) => {
            const stripped = tag.replace(/\s+w:date="[^"]*"/gi, '');
            if (stripped !== tag) changed = true;
            return stripped;
          }
        );

        if (changed) {
          zip.file(entryPath, xml);
        }
      } else if (/^xl\/comments\d*\.xml$/i.test(entryPath)) {
        let xml = await entry.async('text');
        let changed = false;
        xml = xml.replace(/<author>([^<]*)<\/author>/gi, (_m, val: string) => {
          if (val.trim() && val.trim() !== 'Author') {
            anonymizedAuthorCount++;
            changed = true;
            return '<author>Author</author>';
          }
          return _m;
        });
        if (changed) {
          zip.file(entryPath, xml);
        }
      } else if (/^xl\/persons\/person\.xml$/i.test(entryPath)) {
        let xml = await entry.async('text');
        let changed = false;
        xml = xml.replace(/\bdisplayName="([^"]*)"/gi, (_m, val: string) => {
          if (val && val !== 'Author') {
            anonymizedAuthorCount++;
            changed = true;
            return 'displayName="Author"';
          }
          return _m;
        });
        xml = xml.replace(/\buserId="([^"]*)"/gi, (_m, val: string) => {
          if (val) {
            changed = true;
            return 'userId=""';
          }
          return _m;
        });
        if (changed) {
          zip.file(entryPath, xml);
        }
      } else if (/^ppt\/authors\.xml$/i.test(entryPath)) {
        let xml = await entry.async('text');
        let changed = false;
        xml = xml.replace(/\bname="([^"]*)"/gi, (_m, val: string) => {
          if (val && val !== 'Author') {
            anonymizedAuthorCount++;
            changed = true;
            return 'name="Author"';
          }
          return _m;
        });
        xml = xml.replace(/\binitials="([^"]*)"/gi, (_m, val: string) => {
          if (val) {
            changed = true;
            return 'initials=""';
          }
          return _m;
        });
        if (changed) {
          zip.file(entryPath, xml);
        }
      }
    }
  }

  // 再圧縮
  const cleanedBytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  return {
    cleanedBytes,
    detectedMetadata,
    removedPropertiesCount: Math.max(removedCount, detectedMetadata.totalPropertiesFound),
    anonymizedAuthorCount,
    anonymizeAuthorsApplied: anonymizeAuthors,
    filename,
    format: detectOfficeFormat(filename),
    cleanedFileSize: cleanedBytes.byteLength,
    originalFileSize: originalSize,
  };
}

/**
 * テスト・検証用：機密メタデータ（作成者・会社名・更新者等）が含まれる合成サンプルWord文書（.docx）をブラウザ内で即時生成
 */
export async function generateSampleOfficeDocx(): Promise<Uint8Array> {
  const zip = new JSZip();

  // [Content_Types].xml
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`
  );

  // _rels/.rels
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`
  );

  // word/_rels/document.xml.rels
  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>
</Relationships>`
  );

  // word/document.xml（変更履歴入り）
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:commentRangeStart w:id="0"/>
      <w:r>
        <w:t>社外秘 新規事業計画書（提携候補先への提示資料）</w:t>
      </w:r>
      <w:commentRangeEnd w:id="0"/>
      <w:r><w:commentReference w:id="0"/></w:r>
      <w:ins w:id="1" w:author="下請け 田中太郎" w:date="2026-10-20T09:00:00Z">
        <w:r><w:t>（外注レビュー追記）</w:t></w:r>
      </w:ins>
    </w:p>
  </w:body>
</w:document>`
  );

  // word/comments.xml（コメント作成者名入り）
  zip.file(
    'word/comments.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="0" w:author="外注先 山田花子" w:date="2026-10-21T14:30:00Z" w:initials="YH">
    <w:p><w:r><w:t>原価計算の見直しが必要です</w:t></w:r></w:p>
  </w:comment>
</w:comments>`
  );

  // docProps/core.xml（機密情報入り）
  zip.file(
    'docProps/core.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/coreProperties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>極秘_プロジェクトChronos見積</dc:title>
  <dc:subject>事業計画・外注提携先リスト</dc:subject>
  <dc:creator>佐藤 健太郎 (CEO)</dc:creator>
  <cp:keywords>社外秘, 下請け, 原価見積</cp:keywords>
  <dc:description>取引先A社向け最終提案</dc:description>
  <cp:lastModifiedBy>鈴木 一郎 (外部委託リードエンジニア)</cp:lastModifiedBy>
  <cp:revision>7</cp:revision>
  <dcterms:created xsi:type="dcterms:W3CDTF">2026-04-12T10:15:30Z</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">2026-10-24T18:45:10Z</dcterms:modified>
</cp:coreProperties>`
  );

  // docProps/app.xml（会社名・管理者名入り）
  zip.file(
    'docProps/app.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Template>Normal.dotm</Template>
  <TotalTime>320</TotalTime>
  <Application>Microsoft Office Word</Application>
  <Manager>高橋 取締役</Manager>
  <Company>株式会社パートナー開発コンサルティング</Company>
</Properties>`
  );

  return await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
  });
}
