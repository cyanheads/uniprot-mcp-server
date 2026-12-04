/**
 * @fileoverview CommonMark read-back for `content[]` tests: parses rendered
 * Markdown with markdown-it's `commonmark` preset and reports the markup it
 * produced and the plain text it reads back as, so a test can assert that an
 * upstream value renders as literal text (no emphasis, link, or raw HTML) and
 * reads back byte-for-byte.
 * @module tests/markdown-read-back
 */
import MarkdownIt from 'markdown-it';

const md = new MarkdownIt('commonmark');

type Token = ReturnType<typeof md.parse>[number];

/** Markup token types that mean a value was read as syntax, not text. */
const MARKUP = new Set([
  'em_open',
  'strong_open',
  'link_open',
  'image',
  'html_inline',
  'code_inline',
]);

function inlineTokens(markdown: string): Token[] {
  return md.parse(markdown, {}).flatMap((block) => block.children ?? []);
}

/** The inline markup token types the Markdown produced (`em_open`, `link_open`, …), in order. */
export function markupIn(markdown: string): string[] {
  return inlineTokens(markdown)
    .map((t) => t.type)
    .filter((type) => MARKUP.has(type));
}

/**
 * The plain text the Markdown reads back as: text and code-span content in
 * order, soft and hard breaks as `\n`, block boundaries as `\n`.
 */
export function readBack(markdown: string): string {
  return md
    .parse(markdown, {})
    .filter((block) => block.type === 'inline')
    .map((block) =>
      (block.children ?? [])
        .map((t) =>
          t.type === 'text' || t.type === 'code_inline'
            ? t.content
            : t.type === 'softbreak' || t.type === 'hardbreak'
              ? '\n'
              : '',
        )
        .join(''),
    )
    .join('\n');
}

/** The rendered HTML, for asserting on a single line's shape. */
export function renderHtml(markdown: string): string {
  return md.render(markdown);
}
