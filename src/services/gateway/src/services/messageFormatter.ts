/**
 * Cross-platform message formatting for DAT agent results.
 *
 * The LLM (Claude) outputs standard Markdown. Each messaging platform
 * has a different dialect:
 *   - Teams: supports standard Markdown via textFormat: 'markdown'
 *   - Telegram: supports HTML via parse_mode: 'HTML'
 *   - Slack: uses mrkdwn (similar but different from Markdown)
 *
 * These converters transform standard Markdown → platform-specific format.
 * Only applied to LLM result/error text, NOT to hand-crafted approval
 * messages or streaming step updates.
 */

// ---------------------------------------------------------------------------
// Safe wrapper — every call site should use this
// ---------------------------------------------------------------------------

export function safeFormat(
  markdown: string,
  formatter: (md: string) => string,
): string {
  if (!markdown) return markdown;
  try {
    return formatter(markdown);
  } catch {
    // Formatter crashed — return raw text (same as current behavior)
    return markdown;
  }
}

// ---------------------------------------------------------------------------
// Teams — minimal transformation
// Teams Bot Framework with textFormat: 'markdown' handles standard Markdown
// natively (bold, italic, links, lists, code blocks). We only convert
// headings → bold and ensure horizontal rules have blank-line padding.
// ---------------------------------------------------------------------------

export function formatForTeams(markdown: string): string {
  let text = markdown.replace(/\r\n/g, '\n');

  // Convert ATX headings to bold (Teams renders # but inconsistently)
  text = text.replace(/^#{1,6}\s+(.+)$/gm, '**$1**');

  // Ensure horizontal rules have surrounding blank lines
  text = text.replace(/\n?^-{3,}$\n?/gm, '\n\n---\n\n');

  // Collapse 3+ consecutive newlines to 2
  text = text.replace(/\n{3,}/g, '\n\n');

  return text.trim();
}

// ---------------------------------------------------------------------------
// Telegram — convert standard Markdown to HTML
// Using parse_mode: 'HTML' instead of 'Markdown' because HTML is more
// robust (no unmatched-marker parse failures).
//
// CRITICAL: code blocks and inline code are extracted into placeholders
// BEFORE entity escaping to avoid double-escaping their content.
// ---------------------------------------------------------------------------

export function formatForTelegram(markdown: string): string {
  let text = markdown.replace(/\r\n/g, '\n');

  // --- Phase 1: Extract code blocks and inline code into placeholders ---

  const codeBlocks: string[] = [];
  const inlineCodes: string[] = [];

  // Extract fenced code blocks (``` ... ```)
  text = text.replace(/```(?:\w*)\n?([\s\S]*?)```/g, (_match, code: string) => {
    const escaped = escapeHtml(code.trimEnd());
    codeBlocks.push(escaped);
    return `\x00CODEBLOCK_${codeBlocks.length - 1}\x00`;
  });

  // Extract inline code (`...`)
  text = text.replace(/`([^`\n]+)`/g, (_match, code: string) => {
    const escaped = escapeHtml(code);
    inlineCodes.push(escaped);
    return `\x00INLINE_${inlineCodes.length - 1}\x00`;
  });

  // --- Phase 2: Escape HTML entities in remaining text ---
  text = escapeHtml(text);

  // --- Phase 3: Convert Markdown patterns to HTML tags ---

  // Links: [text](url) → <a href="url">text</a>
  // Note: & in URLs was escaped to &amp; in Phase 2 — restore for href
  text = text.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    (_match, linkText: string, url: string) => {
      const cleanUrl = url.replace(/&amp;/g, '&');
      return `<a href="${cleanUrl}">${linkText}</a>`;
    },
  );

  // Bold: **text** → <b>text</b> (must run before italic)
  text = text.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');

  // Italic: *text* → <i>text</i> (run after bold so ** is already consumed)
  text = text.replace(/\*(.+?)\*/g, '<i>$1</i>');

  // Headings: # Heading → <b>Heading</b>
  text = text.replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>');

  // Horizontal rules: --- → em dashes (Telegram HTML has no <hr>)
  text = text.replace(/^-{3,}$/gm, '———');

  // --- Phase 4: Restore placeholders ---

  // Restore inline code
  text = text.replace(/\x00INLINE_(\d+)\x00/g, (_match, idx: string) => {
    return `<code>${inlineCodes[parseInt(idx, 10)]}</code>`;
  });

  // Restore code blocks
  text = text.replace(/\x00CODEBLOCK_(\d+)\x00/g, (_match, idx: string) => {
    return `<pre>${codeBlocks[parseInt(idx, 10)]}</pre>`;
  });

  // Collapse 3+ consecutive newlines to 2
  text = text.replace(/\n{3,}/g, '\n\n');

  return text.trim();
}

// ---------------------------------------------------------------------------
// Slack — convert standard Markdown to Slack mrkdwn
// Key differences: *bold* (not **bold**), _italic_ (not *italic*),
// <url|text> (not [text](url)).
//
// Uses temporary markers for bold to prevent bold→italic interference:
// **text** → MARKER_text_MARKER → then italic *text* → _text_ → then
// restore MARKER → *text*
// ---------------------------------------------------------------------------

export function formatForSlack(markdown: string): string {
  let text = markdown.replace(/\r\n/g, '\n');

  // --- Phase 1: Extract code blocks and inline code into placeholders ---
  // (Slack uses the same ``` and ` syntax, so we just protect them from
  // other transformations)

  const codeBlocks: string[] = [];
  const inlineCodes: string[] = [];

  // Extract fenced code blocks
  text = text.replace(/```(?:\w*)\n?([\s\S]*?)```/g, (_match, code: string) => {
    codeBlocks.push(code.trimEnd());
    return `\x00CODEBLOCK_${codeBlocks.length - 1}\x00`;
  });

  // Extract inline code
  text = text.replace(/`([^`\n]+)`/g, (_match, code: string) => {
    inlineCodes.push(code);
    return `\x00INLINE_${inlineCodes.length - 1}\x00`;
  });

  // --- Phase 2: Escape Slack special characters ---
  text = text.replace(/&/g, '&amp;');
  text = text.replace(/</g, '&lt;');
  text = text.replace(/>/g, '&gt;');

  // --- Phase 3: Convert Markdown patterns to Slack mrkdwn ---

  // Links FIRST: [text](url) → <url|text>
  // Note: & in URLs was escaped — restore for href
  text = text.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    (_match, linkText: string, url: string) => {
      const cleanUrl = url.replace(/&amp;/g, '&');
      return `<${cleanUrl}|${linkText}>`;
    },
  );

  // Bold with temp markers: **text** → temp markers (to avoid italic conflict)
  text = text.replace(/\*\*(.+?)\*\*/g, '\x00BS\x00$1\x00BE\x00');

  // Italic: *text* → _text_ (safe now that ** is consumed)
  text = text.replace(/\*(.+?)\*/g, '_$1_');

  // Restore bold markers: temp → *text*
  text = text.replace(/\x00BS\x00/g, '*');
  text = text.replace(/\x00BE\x00/g, '*');

  // Headings: # Heading → *Heading* (bold in Slack)
  text = text.replace(/^#{1,6}\s+(.+)$/gm, '*$1*');

  // Horizontal rules: --- → em dashes
  text = text.replace(/^-{3,}$/gm, '———');

  // --- Phase 4: Restore placeholders ---

  // Restore inline code (same syntax in Slack)
  text = text.replace(/\x00INLINE_(\d+)\x00/g, (_match, idx: string) => {
    return '`' + inlineCodes[parseInt(idx, 10)] + '`';
  });

  // Restore code blocks (same syntax in Slack)
  text = text.replace(/\x00CODEBLOCK_(\d+)\x00/g, (_match, idx: string) => {
    return '```\n' + codeBlocks[parseInt(idx, 10)] + '\n```';
  });

  // Collapse 3+ consecutive newlines to 2
  text = text.replace(/\n{3,}/g, '\n\n');

  return text.trim();
}

// ---------------------------------------------------------------------------
// WhatsApp — convert standard Markdown to WhatsApp formatting
// WhatsApp supports: *bold*, _italic_, ~strikethrough~, ```code```
//
// Key differences from Markdown: *bold* (not **bold**), same italic conflict
// as Slack. Uses temp markers to avoid bold→italic interference.
// Links are stripped to raw URLs (WhatsApp auto-links URLs).
// ---------------------------------------------------------------------------

export function formatForWhatsapp(markdown: string): string {
  let text = markdown.replace(/\r\n/g, '\n');

  // --- Phase 1: Extract code blocks and inline code into placeholders ---

  const codeBlocks: string[] = [];
  const inlineCodes: string[] = [];

  // Extract fenced code blocks
  text = text.replace(/```(?:\w*)\n?([\s\S]*?)```/g, (_match, code: string) => {
    codeBlocks.push(code.trimEnd());
    return `\x00CODEBLOCK_${codeBlocks.length - 1}\x00`;
  });

  // Extract inline code
  text = text.replace(/`([^`\n]+)`/g, (_match, code: string) => {
    inlineCodes.push(code);
    return `\x00INLINE_${inlineCodes.length - 1}\x00`;
  });

  // --- Phase 2: Convert Markdown patterns to WhatsApp format ---

  // Links: [text](url) → url (WhatsApp auto-links URLs, no link text support)
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$2');

  // Bold with temp markers: **text** → temp markers (to avoid italic conflict)
  text = text.replace(/\*\*(.+?)\*\*/g, '\x00BS\x00$1\x00BE\x00');

  // Italic: *text* → _text_ (safe now that ** is consumed)
  text = text.replace(/\*(.+?)\*/g, '_$1_');

  // Restore bold markers: temp → *text*
  text = text.replace(/\x00BS\x00/g, '*');
  text = text.replace(/\x00BE\x00/g, '*');

  // Headings: # Heading → *Heading* (bold in WhatsApp)
  text = text.replace(/^#{1,6}\s+(.+)$/gm, '*$1*');

  // Strikethrough: ~~text~~ → ~text~
  text = text.replace(/~~(.+?)~~/g, '~$1~');

  // Horizontal rules: --- → em dashes
  text = text.replace(/^-{3,}$/gm, '———');

  // --- Phase 3: Restore placeholders ---

  // Restore inline code (WhatsApp supports single backticks)
  text = text.replace(/\x00INLINE_(\d+)\x00/g, (_match, idx: string) => {
    return '`' + inlineCodes[parseInt(idx, 10)] + '`';
  });

  // Restore code blocks (WhatsApp supports triple backticks)
  text = text.replace(/\x00CODEBLOCK_(\d+)\x00/g, (_match, idx: string) => {
    return '```\n' + codeBlocks[parseInt(idx, 10)] + '\n```';
  });

  // Collapse 3+ consecutive newlines to 2
  text = text.replace(/\n{3,}/g, '\n\n');

  return text.trim();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
