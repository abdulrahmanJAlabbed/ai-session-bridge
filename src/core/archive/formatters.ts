import { escapeHtml } from './security';
import { sanitizeSafeFilename } from '@/core/extraction/dom-parser';
import type { ContentBlock, NormalizedConversation } from '@/core/schema';

function blockToPlainText(b: ContentBlock): string {
  switch (b.type) {
    case 'text':
      return b.text;
    case 'markdown':
      return b.markdown;
    case 'code':
      return b.code;
    case 'heading':
      return b.text;
    case 'quote':
      return b.text;
    case 'thinking':
      return `[Thinking] ${b.text}`;
    case 'math':
      return b.latex;
    case 'list':
      return b.items.map((it, idx) => (b.ordered ? `${idx + 1}. ${it}` : `- ${it}`)).join('\n');
    case 'table':
      return [b.headers.join('\t'), ...b.rows.map((r) => r.join('\t'))].join('\n');
    case 'tool_call':
      return `[Tool Call: ${b.name}] ${JSON.stringify(b.args)}`;
    case 'tool_result':
      return `[Tool Result: ${b.name}] ${JSON.stringify(b.result)}`;
    case 'citation_ref':
      return `[Citation: ${b.citationId}]`;
    case 'image_ref':
      return `[Image: ${b.mediaId}]`;
    case 'media_ref':
      return `[Media: ${b.mediaId}]`;
    case 'artifact_ref':
      return `[Artifact: ${b.artifactId}]`;
    case 'attachment_ref':
      return `[Attachment: ${b.attachmentId}]`;
  }
}

export function formatConversationMarkdown(conv: NormalizedConversation): string {
  const safeTitle = (conv.title ?? 'Untitled Conversation').replace(/\r?\n/g, ' ');
  const completeness = conv.extractionReport?.completeness ?? 'unverified';
  const lines: string[] = [
    '---',
    `id: "${conv.id}"`,
    `platform: "${conv.platform}"`,
    `title: "${safeTitle.replace(/"/g, '\\"')}"`,
    ...(conv.sourceUrl ? [`sourceUrl: "${conv.sourceUrl}"`] : []),
    ...(conv.projectId ? [`projectId: "${conv.projectId}"`] : []),
    `completeness: "${completeness}"`,
    '---',
    '',
    `# ${safeTitle}`,
    '',
  ];

  const mediaById = new Map((conv.media ?? []).map((m) => [m.id, m]));
  const attById = new Map((conv.attachments ?? []).map((a) => [a.id, a]));

  for (const m of conv.messages) {
    const modelTag = m.authorModel ? ` (${m.authorModel})` : '';
    const branchTag = m.siblingIndex !== undefined ? ` [branch #${m.siblingIndex}]` : '';
    lines.push(`## ${m.role.toUpperCase()}${modelTag}${branchTag}`, '');
    for (const b of m.blocks) {
      switch (b.type) {
        case 'heading':
          lines.push(`${'#'.repeat(Math.min(6, Math.max(1, b.level)))} ${b.text}`, '');
          break;
        case 'code':
          lines.push(`\`\`\`${b.language ?? ''}`, b.code, '```', '');
          break;
        case 'math':
          lines.push(b.display ? `$$\n${b.latex}\n$$` : `$${b.latex}$`, '');
          break;
        case 'table':
          if (b.headers.length > 0) {
            lines.push(`| ${b.headers.join(' | ')} |`);
            lines.push(`| ${b.headers.map(() => '---').join(' | ')} |`);
          }
          for (const row of b.rows) {
            lines.push(`| ${row.join(' | ')} |`);
          }
          lines.push('');
          break;
        case 'list':
          b.items.forEach((it, idx) => lines.push(b.ordered ? `${idx + 1}. ${it}` : `- ${it}`));
          lines.push('');
          break;
        case 'quote':
          lines.push(...b.text.split('\n').map((l) => `> ${l}`), '');
          break;
        case 'thinking':
          lines.push('<details><summary>Reasoning</summary>', '', b.text, '', '</details>', '');
          break;
        case 'markdown':
          lines.push(b.markdown, '');
          break;
        case 'text':
          lines.push(b.text, '');
          break;
        case 'image_ref': {
          const media = mediaById.get(b.mediaId);
          const alt = String(media?.rawMeta?.alt || media?.filename || b.mediaId).replace(/[\r\n\]]+/g, ' ');
          if (
            (media?.recoveryStatus === 'original_recovered' || media?.recoveryStatus === 'visual_capture_only') &&
            media.filename
          ) {
            const safe = sanitizeSafeFilename(media.filename, `${b.mediaId}.png`);
            lines.push(`![${alt}](media/${safe})`, '');
          } else if (media?.url && /^https?:\/\//i.test(media.url)) {
            lines.push(`![${alt}](${media.url}) *(status: ${media.recoveryStatus})*`, '');
          } else {
            lines.push(`[Image: ${b.mediaId} (${media?.recoveryStatus ?? 'metadata_only'})]`, '');
          }
          break;
        }
        case 'attachment_ref': {
          const att = attById.get(b.attachmentId);
          if (att?.recoveryStatus === 'original_recovered' && att.safeFilename) {
            lines.push(`[Attachment: ${att.originalFilename}](attachments/${att.safeFilename})`, '');
          } else {
            lines.push(`[Attachment: ${att?.originalFilename ?? b.attachmentId} (${att?.recoveryStatus ?? 'metadata_only'})]`, '');
          }
          break;
        }
        default:
          lines.push(blockToPlainText(b), '');
      }
    }
  }

  if ((conv.citations?.length ?? 0) > 0) {
    lines.push('## Citations', '');
    for (const c of conv.citations ?? []) {
      lines.push(`- [${c.title || c.url}](${c.url})`);
    }
    lines.push('');
  }

  if ((conv.attachments?.length ?? 0) > 0) {
    lines.push('## Attachments', '');
    for (const a of conv.attachments ?? []) {
      lines.push(`- \`${a.originalFilename}\` (${a.origin}, status: **${a.recoveryStatus}**${a.sha256 ? `, sha256: \`${a.sha256.slice(0, 12)}\`` : ''})`);
    }
    lines.push('');
  }

  if ((conv.media?.length ?? 0) > 0) {
    lines.push('## Media & Images', '');
    for (const med of conv.media ?? []) {
      const safe = med.filename ? sanitizeSafeFilename(med.filename, `${med.id}.png`) : undefined;
      const link =
        (med.recoveryStatus === 'original_recovered' || med.recoveryStatus === 'visual_capture_only') && safe
          ? `[${med.filename}](media/${safe})`
          : `\`${med.filename || med.id}\``;
      lines.push(
        `- ${link} (${med.kind}, ${med.mimeType ?? 'unknown'}, status: **${med.recoveryStatus}**${med.sizeBytes ? `, ${Math.round(med.sizeBytes / 1024)} KB` : ''})`
      );
    }
    lines.push('');
  }

  if ((conv.artifacts?.length ?? 0) > 0) {
    lines.push('## Artifacts', '');
    for (const ar of conv.artifacts ?? []) {
      lines.push(`- **${ar.title}** (${ar.kind}, revision ${ar.currentRevision}/${ar.revisions.length})`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function formatConversationHtml(conv: NormalizedConversation): string {
  const sections = conv.messages
    .map((m) => {
      const blocksHtml = m.blocks
        .map((b) => {
          if (b.type === 'code') {
            return `<pre><code class="language-${escapeHtml(b.language ?? 'text')}">${escapeHtml(b.code)}</code></pre>`;
          }
          if (b.type === 'heading') {
            const lvl = Math.min(6, Math.max(1, b.level));
            return `<h${lvl}>${escapeHtml(b.text)}</h${lvl}>`;
          }
          if (b.type === 'table') {
            const ths = b.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('');
            const trs = b.rows
              .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`)
              .join('');
            return `<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
          }
          if (b.type === 'list') {
            const tag = b.ordered ? 'ol' : 'ul';
            return `<${tag}>${b.items.map((it) => `<li>${escapeHtml(it)}</li>`).join('')}</${tag}>`;
          }
          if (b.type === 'quote' || b.type === 'thinking') {
            return `<blockquote>${escapeHtml(b.text)}</blockquote>`;
          }
          return `<p>${escapeHtml(blockToPlainText(b))}</p>`;
        })
        .join('');
      return `<section data-role="${escapeHtml(m.role)}"><h3>${escapeHtml(m.role)}</h3>${blocksHtml}</section>`;
    })
    .join('');

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';"><title>${escapeHtml(conv.title ?? 'Conversation')}</title><style>body{font-family:system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;line-height:1.6}pre{background:#0f172a;color:#e2e8f0;padding:1rem;overflow:auto;border-radius:6px}table{border-collapse:collapse}td,th{border:1px solid #cbd5e1;padding:.4rem .6rem}</style></head><body><h1>${escapeHtml(conv.title ?? 'Conversation')}</h1>${sections}</body></html>`;
}

export function formatConversationPlainText(conv: NormalizedConversation): string {
  return conv.messages
    .map((m) => `${m.role.toUpperCase()}:\n${m.blocks.map(blockToPlainText).join('\n')}`)
    .join('\n\n---\n\n');
}

export function formatConversationJsonl(conv: NormalizedConversation): string {
  return conv.messages.map((m) => JSON.stringify(m)).join('\n') + (conv.messages.length ? '\n' : '');
}

export function formatConversationsCsv(convs: NormalizedConversation[]): string {
  const rows = [['id', 'title', 'platform', 'projectId', 'completeness', 'messages', 'attachments', 'artifacts']];
  for (const c of convs) {
    rows.push([
      c.id,
      c.title ?? '',
      c.platform,
      c.projectId ?? '',
      c.extractionReport?.completeness ?? 'unverified',
      String(c.messages.length),
      String(c.attachments?.length ?? 0),
      String(c.artifacts?.length ?? 0),
    ]);
  }
  return rows.map((r) => r.map((v) => `"${v.replace(/"/g, '""')}"`).join(',')).join('\n');
}

export function formatConversationDocxXml(conv: NormalizedConversation): string {
  const paras = conv.messages
    .flatMap((m) => {
      const roleP = `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${escapeHtml(m.role.toUpperCase())}</w:t></w:r></w:p>`;
      const textP = `<w:p><w:r><w:t xml:space="preserve">${escapeHtml(m.blocks.map(blockToPlainText).join('\n'))}</w:t></w:r></w:p>`;
      return [roleP, textP];
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras}</w:body></w:document>`;
}
