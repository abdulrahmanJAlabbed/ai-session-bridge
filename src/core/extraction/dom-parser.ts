import type {
  ContentBlock,
  NormalizedAttachment,
  NormalizedCitation,
  NormalizedMedia,
} from '@/core/schema';
import type { PlatformId } from '@/core/capabilities/registry';
import { isAllowedAttachmentUrlForPlatform } from '@/core/capabilities/registry';

export interface ParsedDomContent {
  blocks: ContentBlock[];
  citations: NormalizedCitation[];
  attachments: NormalizedAttachment[];
  media: NormalizedMedia[];
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  rtf: 'application/rtf',
  txt: 'text/plain',
  md: 'text/markdown',
  html: 'text/html',
  xml: 'application/xml',
  json: 'application/json',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  tex: 'application/x-tex',
  epub: 'application/epub+zip',
  py: 'text/x-python',
  js: 'text/javascript',
  mjs: 'text/javascript',
  ts: 'text/typescript',
  tsx: 'text/tsx',
  css: 'text/css',
  rs: 'text/x-rust',
  go: 'text/x-go',
  java: 'text/x-java-source',
  c: 'text/x-c',
  cpp: 'text/x-c++',
  h: 'text/x-c',
  php: 'application/x-httpd-php',
  sql: 'application/sql',
  sh: 'application/x-sh',
  ipynb: 'application/x-ipynb+json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  gif: 'image/gif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  avif: 'image/avif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  zip: 'application/zip',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  '7z': 'application/x-7z-compressed',
};

export function inferMimeTypeFromFilename(filename: string, fallback = 'application/octet-stream'): string {
  const clean = filename.split('?')[0]?.split('#')[0] ?? filename;
  const dot = clean.lastIndexOf('.');
  if (dot <= 0 || dot === clean.length - 1) return fallback;
  const ext = clean.slice(dot + 1).toLowerCase();
  return MIME_BY_EXT[ext] ?? fallback;
}

export function extractExtension(filename: string): string | undefined {
  const clean = filename.split('?')[0]?.split('#')[0] ?? filename;
  const dot = clean.lastIndexOf('.');
  if (dot <= 0 || dot === clean.length - 1) return undefined;
  const ext = clean.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
  return ext.length > 0 && ext.length <= 12 ? ext : undefined;
}

/**
 * Produces a Unicode-safe, collision-resistant filename that preserves Arabic, Turkish,
 * CJK, and Latin characters while stripping path traversal, control chars, and Windows reserved names.
 */
export function sanitizeSafeFilename(rawName: string, fallback = 'file'): string {
  const stripped = (rawName || '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/(?:\.\.[\\/])+/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/_+/g, '_')
    .trim()
    .replace(/^[._]+|[.]+$/g, '');

  let safe = stripped.length > 0 ? stripped : fallback;
  // Neutralize Windows reserved device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9)
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(safe)) {
    safe = `_${safe}`;
  }
  if (safe.length > 180) {
    const ext = extractExtension(safe);
    safe = ext ? `${safe.slice(0, 178 - ext.length)}.${ext}` : safe.slice(0, 180);
  }
  return safe;
}

function detectCodeLanguage(codeEl: Element): string | undefined {
  const cls = `${codeEl.className || ''} ${codeEl.parentElement?.className || ''}`;
  const match = cls.match(/(?:language-|lang-)([a-zA-Z0-9_+#.-]+)/);
  if (match?.[1]) return match[1].toLowerCase();
  const dataLang =
    codeEl.getAttribute('data-language') ||
    codeEl.closest('[data-language]')?.getAttribute('data-language');
  if (dataLang) return dataLang.trim().toLowerCase();
  // Check common code header sibling labels (e.g., ChatGPT / Claude code block header bar)
  const pre = codeEl.closest('pre');
  const headerLabel = pre?.parentElement?.querySelector('[data-testid="code-language"], .code-lang, header span');
  const labelText = headerLabel?.textContent?.trim().toLowerCase();
  if (labelText && /^[a-z0-9_+#.-]{1,20}$/.test(labelText) && labelText !== 'copy') {
    return labelText;
  }
  return undefined;
}

function extractLatexFromElement(el: Element): { latex: string; display: boolean } | null {
  const annotation = el.querySelector('annotation[encoding="application/x-tex"]');
  if (annotation?.textContent?.trim()) {
    const display =
      el.classList.contains('katex-display') ||
      el.getAttribute('display') === 'block' ||
      Boolean(el.closest('.katex-display, mjx-container[display="true"]'));
    return { latex: annotation.textContent.trim(), display };
  }
  const dataTex = el.getAttribute('data-tex') || el.getAttribute('data-latex');
  if (dataTex?.trim()) {
    return { latex: dataTex.trim(), display: el.tagName.toLowerCase() === 'div' };
  }
  return null;
}

/**
 * Lossless DOM-to-NormalizedContentBlock extractor:
 * Preserves headings, fenced code blocks with language metadata, tables, KaTeX/MathJax math,
 * ordered/unordered lists, blockquotes, visible thinking/reasoning sections, inline citations,
 * images, audio/video media, and attachment links without executing scripts or dropping structure.
 */
export function parseDomElementToBlocks(
  root: Element,
  options: {
    platform: PlatformId;
    conversationId: string;
    messageId: string;
  }
): ParsedDomContent {
  const blocks: ContentBlock[] = [];
  const citations: NormalizedCitation[] = [];
  const attachments: NormalizedAttachment[] = [];
  const media: NormalizedMedia[] = [];
  const seenUrls = new Set<string>();
  let citSeq = 0;
  let mediaSeq = 0;
  let attSeq = 0;

  const pushText = (raw: string) => {
    const cleaned = raw.replace(/\r\n/g, '\n').trim();
    if (!cleaned) return;
    blocks.push({ type: 'markdown', markdown: cleaned });
  };

  const visit = (node: Node) => {
    if (node.nodeType === 3 /* TEXT_NODE */) {
      const txt = (node.textContent || '').trim();
      if (txt) pushText(txt);
      return;
    }
    if (node.nodeType !== 1 /* ELEMENT_NODE */) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();

    // Never extract executable or UI-chrome control elements
    if (
      tag === 'script' ||
      tag === 'style' ||
      tag === 'noscript' ||
      tag === 'template' ||
      el.getAttribute('aria-hidden') === 'true' && !el.classList.contains('katex')
    ) {
      return;
    }

    // Visible thinking / reasoning blocks (e.g., DeepSeek DeepThink, Claude thinking disclosure)
    if (
      el.matches(
        '[data-testid*="thinking"], [data-role="thinking"], .thinking-content, .ds-think-content, details.thinking'
      )
    ) {
      const thought = (el.textContent || '').replace(/\r\n/g, '\n').trim();
      if (thought) blocks.push({ type: 'thinking', text: thought });
      return;
    }

    // Math (KaTeX / MathJax)
    if (
      el.classList.contains('katex') ||
      el.classList.contains('katex-display') ||
      tag === 'mjx-container' ||
      el.hasAttribute('data-tex') ||
      el.hasAttribute('data-latex')
    ) {
      const math = extractLatexFromElement(el);
      if (math) {
        blocks.push({ type: 'math', latex: math.latex, display: math.display });
        return;
      }
    }

    // Code blocks
    if (tag === 'pre') {
      const codeEl = el.querySelector('code') || el;
      const code = (codeEl.textContent || '').replace(/\r\n/g, '\n');
      if (code.trim().length > 0) {
        blocks.push({
          type: 'code',
          language: detectCodeLanguage(codeEl),
          code: code.replace(/\n$/, ''),
        });
      }
      return;
    }

    // Headings
    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      const text = (el.textContent || '').trim();
      if (text) blocks.push({ type: 'heading', level, text });
      return;
    }

    // Tables
    if (tag === 'table') {
      const headers = Array.from(el.querySelectorAll('thead th, tr:first-child th')).map((th) =>
        (th.textContent || '').trim()
      );
      const bodyRows = Array.from(el.querySelectorAll('tbody tr, tr'))
        .filter((tr) => tr.querySelectorAll('td').length > 0)
        .map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => (td.textContent || '').trim()));
      if (headers.length > 0 || bodyRows.length > 0) {
        blocks.push({ type: 'table', headers, rows: bodyRows });
      }
      return;
    }

    // Lists
    if (tag === 'ul' || tag === 'ol') {
      const items = Array.from(el.children)
        .filter((c) => c.tagName.toLowerCase() === 'li')
        .map((li) => (li.textContent || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      if (items.length > 0) {
        blocks.push({ type: 'list', ordered: tag === 'ol', items });
      }
      return;
    }

    // Blockquotes
    if (tag === 'blockquote') {
      const text = (el.textContent || '').replace(/\r\n/g, '\n').trim();
      if (text) blocks.push({ type: 'quote', text });
      return;
    }

    // Images
    if (tag === 'img') {
      const src = (el.getAttribute('src') || '').trim();
      if (src && !seenUrls.has(`img:${src}`)) {
        seenUrls.add(`img:${src}`);
        mediaSeq += 1;
        const id = `${options.messageId}_img_${mediaSeq}`;
        const allowlisted = isAllowedAttachmentUrlForPlatform(options.platform, src);
        media.push({
          id,
          kind: 'image',
          url: src,
          mimeType: inferMimeTypeFromFilename(src, 'image/png'),
          recoveryStatus: allowlisted ? 'metadata_only' : 'access_denied',
          rawMeta: { alt: el.getAttribute('alt') || undefined, sourceUrlAllowlisted: allowlisted },
        });
        blocks.push({ type: 'image_ref', mediaId: id });
      }
      return;
    }

    // Audio / Video
    if (tag === 'audio' || tag === 'video') {
      const src = (el.getAttribute('src') || el.querySelector('source')?.getAttribute('src') || '').trim();
      if (src && !seenUrls.has(`${tag}:${src}`)) {
        seenUrls.add(`${tag}:${src}`);
        mediaSeq += 1;
        const id = `${options.messageId}_${tag}_${mediaSeq}`;
        const allowlisted = isAllowedAttachmentUrlForPlatform(options.platform, src);
        media.push({
          id,
          kind: tag as 'audio' | 'video',
          url: src,
          mimeType:
            el.querySelector('source')?.getAttribute('type') ||
            inferMimeTypeFromFilename(src, tag === 'audio' ? 'audio/mpeg' : 'video/mp4'),
          voiceOrigin: tag === 'audio' ? 'platform_native' : undefined,
          recoveryStatus: allowlisted ? 'metadata_only' : 'access_denied',
          rawMeta: { sourceUrlAllowlisted: allowlisted },
        });
        blocks.push({ type: 'media_ref', mediaId: id });
      }
      return;
    }

    // Links: distinguish downloadable file attachments vs web citations
    if (tag === 'a') {
      const href = (el.getAttribute('href') || '').trim();
      const label = (el.textContent || el.getAttribute('aria-label') || '').trim();
      if (!href || href.startsWith('javascript:') || href === '#') {
        if (label) pushText(label);
        return;
      }
      const isDownloadLink =
        el.hasAttribute('download') ||
        Boolean(el.closest('[data-testid*="attachment"], .attachment-card, .file-chip')) ||
        /\.(pdf|docx?|pptx?|xlsx?|csv|tsv|zip|tar|gz|7z|py|ts|js|json|yaml|yml|epub|mp4|mp3|wav|png|jpe?g|webp|svg)(\?|$)/i.test(
          href
        );

      if (isDownloadLink) {
        if (!seenUrls.has(`att:${href}`)) {
          seenUrls.add(`att:${href}`);
          attSeq += 1;
          const id = `${options.messageId}_att_${attSeq}`;
          const rawName =
            el.getAttribute('download') ||
            label ||
            href.split('/').pop()?.split('?')[0] ||
            `attachment_${attSeq}`;
          const allowlisted = isAllowedAttachmentUrlForPlatform(options.platform, href);
          attachments.push({
            id,
            originalFilename: rawName,
            safeFilename: sanitizeSafeFilename(rawName, `attachment_${attSeq}`),
            extension: extractExtension(rawName) || extractExtension(href),
            mimeType: inferMimeTypeFromFilename(rawName),
            sourceConversationId: options.conversationId,
            sourceMessageId: options.messageId,
            origin: 'generated',
            recoveryStatus: allowlisted ? 'metadata_only' : 'access_denied',
            sourceUrlAllowlisted: allowlisted,
            rawMeta: { url: href },
          });
          blocks.push({ type: 'attachment_ref', attachmentId: id });
        }
        return;
      }

      if (/^https?:\/\//i.test(href) && !seenUrls.has(`cit:${href}`)) {
        seenUrls.add(`cit:${href}`);
        citSeq += 1;
        const id = `${options.messageId}_cit_${citSeq}`;
        citations.push({
          id,
          url: href,
          title: label || undefined,
        });
        if (label) {
          pushText(`[${label}](${href})`);
        } else {
          blocks.push({ type: 'citation_ref', citationId: id });
        }
        return;
      }
      if (label) pushText(label);
      return;
    }

    // Paragraph with potential inline code/links/math
    if (tag === 'p') {
      const hasComplexChild = Boolean(
        el.querySelector('pre, table, img, audio, video, .katex, mjx-container, a[download]')
      );
      if (!hasComplexChild) {
        const inlineMd = serializeInlineParagraph(el, citations, seenUrls, options.messageId, () => ++citSeq);
        if (inlineMd.trim()) {
          blocks.push({ type: 'markdown', markdown: inlineMd.trim() });
          return;
        }
      }
    }

    // Generic container: recurse into child nodes
    for (const child of Array.from(el.childNodes)) {
      visit(child);
    }
  };

  for (const child of Array.from(root.childNodes)) {
    visit(child);
  }

  return { blocks, citations, attachments, media };
}

function serializeInlineParagraph(
  el: Element,
  citations: NormalizedCitation[],
  seenUrls: Set<string>,
  messageId: string,
  nextCitId: () => number
): string {
  const parts: string[] = [];
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === 3) {
      parts.push(child.textContent || '');
    } else if (child.nodeType === 1) {
      const c = child as Element;
      const t = c.tagName.toLowerCase();
      if (t === 'code') {
        parts.push(`\`${c.textContent || ''}\``);
      } else if (t === 'strong' || t === 'b') {
        parts.push(`**${c.textContent || ''}**`);
      } else if (t === 'em' || t === 'i') {
        parts.push(`*${c.textContent || ''}*`);
      } else if (t === 'br') {
        parts.push('\n');
      } else if (t === 'a') {
        const href = (c.getAttribute('href') || '').trim();
        const label = (c.textContent || '').trim();
        if (/^https?:\/\//i.test(href)) {
          if (!seenUrls.has(`cit:${href}`)) {
            seenUrls.add(`cit:${href}`);
            citations.push({ id: `${messageId}_cit_${nextCitId()}`, url: href, title: label || undefined });
          }
          parts.push(label ? `[${label}](${href})` : href);
        } else {
          parts.push(label);
        }
      } else {
        parts.push(c.textContent || '');
      }
    }
  }
  return parts.join('').replace(/[ \t]+\n/g, '\n');
}
