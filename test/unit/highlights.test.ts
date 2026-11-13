import * as assert from 'node:assert/strict';
import { addHighlight, carveHighlights, highlightAt, HighlightContext, isFullyHighlighted } from '../../src/core/highlights';
import { Highlight } from '../../src/core/model';

function makeContext(): HighlightContext {
  let counter = 0;
  return {
    anchorText: (start, end) => [`line ${start}`, `line ${end}`],
    now: () => 'now',
    newId: () => `id${++counter}`,
  };
}

function highlight(id: string, startLine: number, endLine: number, color: Highlight['color'] = 'yellow'): Highlight {
  return { id, startLine, endLine, anchorText: [`line ${startLine}`, `line ${endLine}`], color, createdAt: 'then' };
}

const ranges = (hs: Highlight[]) => hs.map((h) => `${h.startLine}-${h.endLine}:${h.color}`);

describe('highlights', () => {
  it('adds a highlight to an empty list', () => {
    const result = addHighlight([], 3, 5, 'yellow', makeContext());
    assert.deepEqual(ranges(result), ['3-5:yellow']);
    assert.deepEqual(result[0].anchorText, ['line 3', 'line 5']);
    assert.equal(result[0].createdAt, 'now');
  });

  it('detects fully and partly highlighted selections', () => {
    const hs = [highlight('a', 3, 5), highlight('b', 6, 6, 'green')];
    assert.equal(isFullyHighlighted(hs, 3, 6), true);
    assert.equal(isFullyHighlighted(hs, 4, 4), true);
    assert.equal(isFullyHighlighted(hs, 5, 7), false);
    assert.equal(isFullyHighlighted([], 1, 1), false);
    assert.equal(highlightAt(hs, 6)?.id, 'b');
    assert.equal(highlightAt(hs, 9), undefined);
  });

  it('removes a whole highlight', () => {
    assert.deepEqual(carveHighlights([highlight('a', 3, 5)], 3, 5, makeContext()), []);
    assert.deepEqual(carveHighlights([highlight('a', 3, 5)], 1, 9, makeContext()), []);
  });

  it('leaves untouched highlights exactly as they were', () => {
    const a = highlight('a', 3, 5);
    const result = carveHighlights([a], 7, 9, makeContext());
    assert.equal(result[0], a);
  });

  it('shrinks a highlight from the top or bottom', () => {
    const top = carveHighlights([highlight('a', 3, 8)], 1, 4, makeContext());
    assert.deepEqual(ranges(top), ['5-8:yellow']);
    assert.equal(top[0].id, 'a');
    assert.deepEqual(top[0].anchorText, ['line 5', 'line 8']);

    const bottom = carveHighlights([highlight('a', 3, 8)], 7, 10, makeContext());
    assert.deepEqual(ranges(bottom), ['3-6:yellow']);
    assert.equal(bottom[0].id, 'a');
  });

  it('splits a highlight when the middle is removed', () => {
    const result = carveHighlights([highlight('a', 3, 9)], 5, 6, makeContext());
    assert.deepEqual(ranges(result), ['3-4:yellow', '7-9:yellow']);
    assert.equal(result[0].id, 'a');
    assert.notEqual(result[1].id, 'a');
  });

  it('replaces the colour of lines that were already highlighted', () => {
    const result = addHighlight([highlight('a', 3, 9)], 5, 6, 'pink', makeContext());
    assert.deepEqual(ranges(result), ['3-4:yellow', '5-6:pink', '7-9:yellow']);
  });

  it('merges with adjacent highlights of the same colour', () => {
    const result = addHighlight([highlight('a', 3, 4), highlight('b', 8, 9)], 5, 7, 'yellow', makeContext());
    assert.deepEqual(ranges(result), ['3-9:yellow']);
    assert.deepEqual(result[0].anchorText, ['line 3', 'line 9']);
    assert.equal(result[0].createdAt, 'then');
  });

  it('does not merge with a different colour or a non-adjacent highlight', () => {
    const result = addHighlight([highlight('a', 3, 4, 'green'), highlight('b', 9, 9)], 5, 7, 'yellow', makeContext());
    assert.deepEqual(ranges(result), ['3-4:green', '5-7:yellow', '9-9:yellow']);
  });

  it('does not modify its input', () => {
    const input = [highlight('a', 3, 9)];
    const snapshot = JSON.stringify(input);
    addHighlight(input, 5, 6, 'blue', makeContext());
    carveHighlights(input, 4, 4, makeContext());
    assert.equal(JSON.stringify(input), snapshot);
  });

  it('never leaves an explicit "outdated: undefined" on results', () => {
    const outdated = { ...highlight('a', 3, 9), outdated: true };
    const result = carveHighlights([outdated], 5, 6, makeContext());
    for (const h of result) {
      assert.equal('outdated' in h, false);
    }
  });
});
