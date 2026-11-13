import * as assert from 'node:assert/strict';
import {
  captureAnchorText,
  clampLine,
  normalizeLine,
  reanchor,
  shiftLine,
  shiftRange,
  similarity,
  TextChange,
} from '../../src/core/anchor';

/** Shorthand for a change: replace (startLine,startCol)-(endLine,endCol) with text. */
function change(startLine: number, startCol: number, endLine: number, endCol: number, text: string): TextChange {
  return { startLine, startCol, endLine, endCol, text };
}

const insertAt = (line: number, col: number, text: string) => change(line, col, line, col, text);
/** Deletes whole lines `from..to` (inclusive), the way "Delete Line" does. */
const deleteLines = (from: number, to: number) => change(from, 0, to + 1, 0, '');

describe('anchor: basics', () => {
  it('normalises whitespace so re-indenting does not matter', () => {
    assert.equal(normalizeLine('   const  a =\t1;  '), 'const a = 1;');
    assert.equal(normalizeLine('\t\t'), '');
  });

  it('clamps lines into the file', () => {
    assert.equal(clampLine(0, 10), 1);
    assert.equal(clampLine(11, 10), 10);
    assert.equal(clampLine(5, 0), 1);
  });

  it('captures the first and last line of a range', () => {
    const lines = ['a', '  b  ', 'c'];
    assert.deepEqual(captureAnchorText(lines, 2, 3), ['b', 'c']);
    assert.deepEqual(captureAnchorText(lines, 3, 9), ['c', '']);
  });
});

describe('anchor: following edits (shiftLine / shiftRange)', () => {
  it('ignores edits below', () => {
    assert.deepEqual(shiftRange(5, 7, insertAt(8, 0, 'x\n')), { startLine: 5, endLine: 7, swallowed: false });
    assert.deepEqual(shiftRange(5, 7, deleteLines(9, 12)), { startLine: 5, endLine: 7, swallowed: false });
  });

  it('moves down when lines are inserted above', () => {
    assert.deepEqual(shiftRange(5, 7, insertAt(2, 0, 'a\nb\n')), { startLine: 7, endLine: 9, swallowed: false });
    // Enter at the end of the line just above
    assert.deepEqual(shiftRange(5, 7, insertAt(4, 10, '\n')), { startLine: 6, endLine: 8, swallowed: false });
  });

  it('moves up when lines are deleted above', () => {
    assert.deepEqual(shiftRange(5, 7, deleteLines(1, 2)), { startLine: 3, endLine: 5, swallowed: false });
    // joining line 4 onto line 3 (backspace at the start of line 4)
    assert.deepEqual(shiftRange(5, 7, change(3, 8, 4, 0, '')), { startLine: 4, endLine: 6, swallowed: false });
  });

  it('typing inside an annotated line does not move it', () => {
    assert.deepEqual(shiftRange(5, 5, insertAt(5, 3, 'abc')), { startLine: 5, endLine: 5, swallowed: false });
    assert.deepEqual(shiftRange(5, 5, change(5, 0, 5, 4, 'x')), { startLine: 5, endLine: 5, swallowed: false });
  });

  it('Enter at the start of an annotated line pushes it down with its code', () => {
    assert.deepEqual(shiftRange(5, 5, insertAt(5, 0, '\n')), { startLine: 6, endLine: 6, swallowed: false });
  });

  it('Enter at the end (or middle) of an annotated line leaves it in place', () => {
    assert.deepEqual(shiftRange(5, 5, insertAt(5, 12, '\n')), { startLine: 5, endLine: 5, swallowed: false });
    assert.deepEqual(shiftLine(5, insertAt(5, 12, '\n')), { line: 5, swallowed: false });
  });

  it('grows when lines are inserted inside a multi-line range', () => {
    assert.deepEqual(shiftRange(5, 7, insertAt(6, 0, 'new\n')), { startLine: 5, endLine: 8, swallowed: false });
    assert.deepEqual(shiftRange(5, 7, insertAt(5, 4, '\n')), { startLine: 5, endLine: 8, swallowed: false });
  });

  it('shrinks when lines inside the range are deleted', () => {
    assert.deepEqual(shiftRange(5, 9, deleteLines(6, 7)), { startLine: 5, endLine: 7, swallowed: false });
  });

  it('shrinks when the last lines of the range are deleted', () => {
    assert.deepEqual(shiftRange(5, 8, deleteLines(7, 8)), { startLine: 5, endLine: 6, swallowed: false });
    // deleting the tail of the range plus lines beyond it
    assert.deepEqual(shiftRange(5, 8, deleteLines(7, 12)), { startLine: 5, endLine: 6, swallowed: false });
  });

  it('keeps the remaining lines when the first lines of the range are deleted', () => {
    const result = shiftRange(5, 8, deleteLines(4, 6));
    assert.equal(result.startLine, 4);
    assert.equal(result.endLine, 5);
    assert.equal(result.swallowed, true); // first line is gone: caller re-checks the anchor
  });

  it('collapses and reports "swallowed" when the whole range is deleted', () => {
    assert.deepEqual(shiftRange(5, 6, deleteLines(5, 6)), { startLine: 5, endLine: 5, swallowed: true });
    assert.deepEqual(shiftRange(5, 5, deleteLines(3, 9)), { startLine: 3, endLine: 3, swallowed: true });
  });

  it('reports "swallowed" when a block containing the range is replaced', () => {
    const result = shiftRange(5, 5, change(3, 0, 9, 4, 'one\ntwo\nthree'));
    assert.equal(result.swallowed, true);
    assert.ok(result.startLine >= 3 && result.startLine <= 5);
  });

  it('never produces a line below 1 or an inverted range', () => {
    const result = shiftRange(1, 2, deleteLines(1, 5));
    assert.ok(result.startLine >= 1);
    assert.ok(result.endLine >= result.startLine);
  });

  it('handles replacing a selection with multi-line text above the range', () => {
    // replace part of line 2 through part of line 3 (1 line break) with text containing 3 line breaks: +2
    assert.deepEqual(shiftRange(10, 11, change(2, 4, 3, 2, 'a\nb\nc\nd')), {
      startLine: 12,
      endLine: 13,
      swallowed: false,
    });
  });
});

describe('anchor: similarity', () => {
  it('is 1 for identical and 0 for unrelated text', () => {
    assert.equal(similarity('abc', 'abc'), 1);
    assert.equal(similarity('abcdef', 'uvwxyz'), 0);
    assert.equal(similarity('a', 'b'), 0);
  });

  it('is high for a small edit and low for a rewrite', () => {
    assert.ok(similarity('const total = price * qty;', 'const total = price * quantity;') > 0.7);
    assert.ok(similarity('const total = price * qty;', 'if (user.isAdmin) { return; }') < 0.4);
  });
});

describe('anchor: finding annotations again (reanchor)', () => {
  const file = [
    'import a from "a";', //            1
    '', //                              2
    'function total(items) {', //       3
    '  let sum = 0;', //                4
    '  for (const i of items) {', //    5
    '    sum += i.price;', //           6
    '  }', //                           7
    '  return sum;', //                 8
    '}', //                             9
    '', //                             10
    'export default total;', //        11
  ];
  const anchorFor = (start: number, end: number) => ({
    startLine: start,
    endLine: end,
    anchorText: captureAnchorText(file, start, end),
  });

  it('reports unchanged when the text is still in place', () => {
    assert.deepEqual(reanchor(anchorFor(4, 6), file), { startLine: 4, endLine: 6, status: 'unchanged' });
  });

  it('still matches after re-indenting', () => {
    const reindented = file.map((l) => '\t\t' + l.trim());
    assert.equal(reanchor(anchorFor(4, 6), reindented).status, 'unchanged');
  });

  it('follows code that moved down because lines were added above', () => {
    const changed = ['// header', '// more', ...file];
    assert.deepEqual(reanchor(anchorFor(4, 6), changed), { startLine: 6, endLine: 8, status: 'moved' });
    assert.deepEqual(reanchor(anchorFor(8, 8), changed), { startLine: 10, endLine: 10, status: 'moved' });
  });

  it('follows code that moved up because lines were removed above', () => {
    const changed = file.slice(2);
    assert.deepEqual(reanchor(anchorFor(8, 8), changed), { startLine: 6, endLine: 6, status: 'moved' });
  });

  it('picks the nearest candidate when the line appears more than once', () => {
    const dup = ['x = 1', 'noise', 'x = 1', 'noise', 'noise', 'x = 1'];
    const anchor = { startLine: 4, endLine: 4, anchorText: ['x = 1', 'x = 1'] as [string, string] };
    assert.deepEqual(reanchor(anchor, dup), { startLine: 3, endLine: 3, status: 'moved' });
  });

  it('adapts when lines were added inside a multi-line range', () => {
    const changed = [...file.slice(0, 5), '    // explain', '    log(i);', ...file.slice(5)];
    // original range 3..8 (signature down to the return) is now 3..10
    assert.deepEqual(reanchor(anchorFor(3, 8), changed), { startLine: 3, endLine: 10, status: 'moved' });
  });

  it('known limit: growth inside a range goes unnoticed when a generic last line still matches in place', () => {
    const changed = [...file.slice(0, 5), '    // explain', '    log(i);', ...file.slice(5)];
    // Range 3..9 ended on "}". After the insertion line 9 is the loop's "}", so the
    // remembered text still matches at the remembered lines. (Edits made inside the
    // editor are tracked exactly; this only affects changes made outside it.)
    assert.deepEqual(reanchor(anchorFor(3, 9), changed), { startLine: 3, endLine: 9, status: 'unchanged' });
  });

  it('uses the first line when the last line of a range is gone', () => {
    const changed = [...file];
    changed[5] = '    sum = sum + i.price * i.qty;'; // line 6 rewritten beyond recognition? no: still findable by first line
    const result = reanchor(anchorFor(4, 6), ['// new', ...changed]);
    assert.deepEqual(result, { startLine: 5, endLine: 7, status: 'moved' });
  });

  it('uses the last line when the first line of a range is gone', () => {
    const changed = ['// new', ...file];
    changed[4] = '  var s = 0, n = 0, extra = {};';
    const result = reanchor(anchorFor(4, 6), changed);
    assert.deepEqual(result, { startLine: 5, endLine: 7, status: 'moved' });
  });

  it('recognises a line that was edited in place', () => {
    const changed = [...file];
    changed[7] = '  return sum * taxRate;';
    assert.deepEqual(reanchor(anchorFor(8, 8), changed), { startLine: 8, endLine: 8, status: 'moved' });
  });

  it('gives up (outdated) when the code is gone, keeping a valid position', () => {
    const changed = ['completely', 'different', 'content'];
    const result = reanchor(anchorFor(8, 8), changed);
    assert.equal(result.status, 'outdated');
    assert.deepEqual([result.startLine, result.endLine], [3, 3]);
  });

  it('does not use partial or fuzzy matches in exactOnly mode', () => {
    const changed = [...file];
    changed[7] = '  return sum * taxRate;';
    assert.equal(reanchor(anchorFor(8, 8), changed, { exactOnly: true }).status, 'outdated');
    assert.equal(reanchor(anchorFor(8, 8), ['x', ...file], { exactOnly: true }).status, 'moved');
  });

  it('trusts the line numbers when there is no anchor text (blank lines, hand-written notes)', () => {
    assert.equal(reanchor(anchorFor(2, 2), file).status, 'unchanged');
    const changed = [...file];
    changed[1] = 'now has text';
    assert.deepEqual(reanchor(anchorFor(2, 2), changed), { startLine: 2, endLine: 2, status: 'unchanged' });
    const handWritten = { startLine: 4, endLine: 6, anchorText: ['', ''] as [string, string] };
    assert.deepEqual(reanchor(handWritten, file), { startLine: 4, endLine: 6, status: 'unchanged' });
    // ...unless they point beyond the end of the file
    assert.equal(reanchor({ ...handWritten, startLine: 40, endLine: 42 }, file).status, 'outdated');
  });

  it('does not snap a multi-line range onto a generic line like "}"', () => {
    const anchor = { startLine: 2, endLine: 4, anchorText: ['}', 'gone forever'] as [string, string] };
    assert.equal(reanchor(anchor, ['a', 'b', 'c', '}', 'd']).status, 'outdated');
  });

  it('copes with an empty document', () => {
    const result = reanchor(anchorFor(4, 6), []);
    assert.equal(result.status, 'outdated');
    assert.deepEqual([result.startLine, result.endLine], [1, 1]);
  });
});
