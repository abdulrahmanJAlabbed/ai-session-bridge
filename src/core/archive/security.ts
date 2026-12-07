export function redactSecrets(text: string): { redacted: string; findingsCount: number } {
  let count = 0;
  const patterns: RegExp[] = [
    /sk-ant-[A-Za-z0-9_-]{20,}/g,
    /sk-[A-Za-z0-9]{20,}/g,
    /ghp_[A-Za-z0-9]{30,}/g,
    /gho_[A-Za-z0-9]{30,}/g,
    /AKIA[0-9A-Z]{16}/g,
    /AIza[0-9A-Za-z_-]{35}/g,
    /Bearer\s+[A-Za-z0-9._-]{10,}/gi,
    /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
    /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g,
  ];
  let redacted = text;
  for (const p of patterns) {
    redacted = redacted.replace(p, () => { count++; return '[REDACTED]'; });
  }
  return { redacted, findingsCount: count };
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function neutralizePromptInjection(text: string): { text: string; flagged: boolean } {
  const cleaned = text.replace(/[\u{E0000}-\u{E007F}]/gu, '');
  const markers = /ignore (?:all )?previous instructions|system prompt|jailbreak/i;
  const flagged = markers.test(text) || text !== cleaned;
  return { text: cleaned, flagged };
}

export async function computeSha256Hex(bytes: Uint8Array | string): Promise<string> {
  const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  const buf = await crypto.subtle.digest('SHA-256', data as BufferSource);
  const arr = new Uint8Array(buf);
  return Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('');
}