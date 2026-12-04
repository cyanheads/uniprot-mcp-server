/**
 * @fileoverview Markdown-shaped values for `content[]` escaping tests, and the
 * differential check they run under: a record rendered once with plain
 * placeholder values and once with Markdown-shaped ones must parse to the same
 * structure — under CommonMark and under GFM's tables and strikethrough — and
 * read back the same text, each placeholder replaced by its value. A value that
 * opens emphasis, a link, raw HTML, a heading, a quote, a list, a table cell,
 * or an entity, or that template text completes into one, fails the check.
 * @module tests/markdown-shaped
 */
import MarkdownIt from 'markdown-it';
import { expect } from 'vitest';
import { readBack } from './markdown-read-back.js';

/**
 * One value per construct an upstream or caller string can open, several of
 * them as UniProt publishes them (allele names, Rhea polymer notation, a PATRIC
 * ID, the length facet's last label), plus values whose last characters the
 * template's next text could complete (`x<`, `x&amp`, a trailing backslash).
 */
export const MARKDOWN_SHAPED = [
  'allele CYP2D6*21 and allele CYP2D6*46',
  '*emphasis* and _x_ and __strong__',
  '[a](b) and [1,4-alpha-D-glucosyl](n) and [2Fe-2S](GS)4',
  '<b>bold</b> and <https://example.org>',
  'fig|1411691.4.peg.3435 | cell',
  '&amp; and &copy; and AT&T',
  '# leading hash',
  '>= 801',
  '- item',
  '1. item',
  'trailing spaces  ',
  '  leading spaces',
  'ends ###',
  '`tick` and ~strike~ and ~~gone~~',
  'x<',
  'x&amp',
  'back\\',
  'a_',
] as const;

/** A plain value no template alters and no other placeholder contains: `zq0zq`, `zq1zq`, … */
export function placeholder(index: number): string {
  return `zq${index}zq`;
}

const commonmark = new MarkdownIt('commonmark');
/** markdown-it's default preset: GFM tables and strikethrough on, raw HTML off. */
const gfm = new MarkdownIt();

/** Every token type a parse produces, block and inline, text runs left out. */
function structure(parser: typeof commonmark, markdown: string): string[] {
  return parser
    .parse(markdown, {})
    .flatMap((block) => [
      block.type,
      ...(block.children ?? []).map((t) => t.type).filter((type) => type !== 'text'),
    ]);
}

/**
 * Asserts `shaped` — `plain` rendered with Markdown-shaped values — adds no
 * markup and reads back exactly: the same block and inline structure as `plain`
 * under CommonMark and GFM, and `plain`'s CommonMark read-back with each
 * placeholder in `values` replaced by its value.
 */
export function expectReadsBackAsValues(
  plain: string,
  shaped: string,
  values: ReadonlyMap<string, string>,
): void {
  expect(structure(commonmark, shaped)).toEqual(structure(commonmark, plain));
  expect(structure(gfm, shaped)).toEqual(structure(gfm, plain));
  let expected = readBack(plain);
  for (const [key, value] of values) expected = expected.replaceAll(key, () => value);
  expect(readBack(shaped)).toBe(expected);
}

/** The content of every fenced code block in `markdown`, in order. */
export function fenceContents(markdown: string): string[] {
  return commonmark
    .parse(markdown, {})
    .filter((token) => token.type === 'fence')
    .map((token) => token.content);
}

/** Every GFM table row in `markdown`, header row first, as the text each cell reads back as. */
export function tableRows(markdown: string): string[][] {
  const rows: string[][] = [];
  let inCell = false;
  for (const token of gfm.parse(markdown, {})) {
    if (token.type === 'tr_open') rows.push([]);
    else if (token.type === 'th_open' || token.type === 'td_open') inCell = true;
    else if (token.type === 'th_close' || token.type === 'td_close') inCell = false;
    else if (token.type === 'inline' && inCell) {
      const cell = (token.children ?? [])
        .map((t) => (t.type === 'text' || t.type === 'code_inline' ? t.content : ''))
        .join('');
      rows.at(-1)?.push(cell);
    }
  }
  return rows;
}
