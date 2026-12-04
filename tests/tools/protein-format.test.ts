/**
 * @fileoverview Tests for the shared `content[]` fragments in protein-format:
 *   the escaping rule, tabled once here over every Markdown-shaped value — a
 *   molecule label, sequence flags, an inactive accession's free-text reasons,
 *   and a notice (with and without a code-span range) each read back exactly in
 *   the slots the tools place them. Per-tool tests prove only the wiring.
 * @module tests/tools/protein-format.test
 */

import { describe, expect, it } from 'vitest';
import {
  inactiveDescription,
  lengthLabel,
  moleculeLabel,
  quoteNotice,
} from '@/mcp-server/tools/protein-format.js';
import { describeInactiveInFull } from '@/services/uniprot/types.js';
import { markupIn, readBack } from '../markdown-read-back.js';
import { expectReadsBackAsValues, MARKDOWN_SHAPED, placeholder } from '../markdown-shaped.js';

const KEY = placeholder(0);
const values = (value: string) => new Map([[KEY, value]]);

describe('moleculeLabel', () => {
  it('renders nothing without a molecule, and "<molecule>: " with one (characterization)', () => {
    expect(moleculeLabel(undefined)).toBe('');
    expect(moleculeLabel('Isoform 2')).toBe('Isoform 2: ');
  });

  /** Where the tools place a label: a list item, after a bold label, and on an indented continuation line. */
  const slots = [
    (label: string) => `- ${label}text`,
    (label: string) => `**Function:** ${label}text`,
    (label: string) => `- row\n  ${label}text`,
  ];

  it.each(MARKDOWN_SHAPED)('escapes the molecule %j so it reads back as written', (value) => {
    for (const slot of slots) {
      expectReadsBackAsValues(slot(moleculeLabel(KEY)), slot(moleculeLabel(value)), values(value));
    }
  });
});

describe('lengthLabel', () => {
  it('renders the length, with the flags joined in parentheses (characterization)', () => {
    expect(lengthLabel(393, undefined)).toBe('393 aa');
    expect(lengthLabel(393, [])).toBe('393 aa');
    expect(lengthLabel(50, ['Fragment', 'Precursor'])).toBe('50 aa (Fragment, Precursor)');
  });

  it.each(MARKDOWN_SHAPED)('escapes the flag %j so it reads back as written', (value) => {
    const slot = (label: string) =>
      `Reviewed (Swiss-Prot) · ${label} · 1: Evidence at protein level`;
    expectReadsBackAsValues(
      slot(lengthLabel(50, [KEY, 'Precursor'])),
      slot(lengthLabel(50, [value, 'Precursor'])),
      values(value),
    );
    expect(readBack(slot(lengthLabel(50, [value])))).toContain(`50 aa (${value})`);
  });
});

describe('inactiveDescription', () => {
  it('matches describeInactiveInFull for UniProt-shaped reasons (characterization)', () => {
    const deleted = {
      accession: 'Q9ZZZ9',
      reason: 'DELETED',
      deletedReason: 'Not part of a reference proteome',
      uniParcId: 'UPI000008B5B6',
    };
    const merged = { accession: 'Q13140', reason: 'MERGED', replacedBy: ['P02768'] };
    expect(inactiveDescription(deleted)).toBe(describeInactiveInFull(deleted));
    expect(inactiveDescription(merged)).toBe(describeInactiveInFull(merged));
  });

  it.each(MARKDOWN_SHAPED)('escapes a reason %j and keeps the identifiers as written', (value) => {
    const entry = (text: string) => ({
      accession: 'Q9ZZZ9',
      reason: text,
      deletedReason: text,
      replacedBy: ['P02768'],
      uniParcId: 'UPI000008B5B6',
    });
    const slot = (description: string) => `- **Q9ZZZ9** — ${description}`;
    expectReadsBackAsValues(
      slot(inactiveDescription(entry(KEY))),
      slot(inactiveDescription(entry(value))),
      values(value),
    );
    expect(inactiveDescription(entry(value))).toMatch(/^Q9ZZZ9 is inactive in UniProtKB \(/);
    expect(inactiveDescription(entry(value))).toContain(
      ': replaced by P02768. Its sequence survives in UniParc as UPI000008B5B6.',
    );
  });
});

describe('quoteNotice', () => {
  it.each(MARKDOWN_SHAPED)('quotes a notice naming %j so it reads back as written', (value) => {
    const notice = (text: string) => `Taxon ${text} matched nothing.\n${text}`;
    const quoted = quoteNotice(notice(value));
    expect(quoted.split('\n').every((line) => line.startsWith('> '))).toBe(true);
    expectReadsBackAsValues(quoteNotice(notice(KEY)), quoted, values(value));
  });

  it.each(MARKDOWN_SHAPED)('renders a copyable range %j as a code span', (value) => {
    const notice = `Re-call with ticket "${value}" to keep polling it.`;
    const start = notice.indexOf('"') + 1;
    const quoted = quoteNotice(notice, { start, end: start + value.length });
    expect(markupIn(quoted)).toEqual(['code_inline']);
    expect(readBack(quoted)).toBe(notice);
  });

  it('escapes a copyable range holding a line break, or an empty one, as text', () => {
    for (const value of ['a\n*b*', '']) {
      const notice = `No proteins matched the filter "${value}".`;
      const start = notice.indexOf('"') + 1;
      const quoted = quoteNotice(notice, { start, end: start + value.length });
      expect(markupIn(quoted)).toEqual([]);
      expect(readBack(quoted)).toBe(notice);
    }
  });
});
