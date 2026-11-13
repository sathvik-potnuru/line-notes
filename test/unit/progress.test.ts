import * as assert from 'node:assert/strict';
import {
  countLines,
  effectiveLineCount,
  formatLineRange,
  formatRelativeTime,
  progressBar,
  readPercent,
  splitLines,
  truncate,
} from '../../src/core/progress';

describe('progress', () => {
  it('does not count the empty line after a final newline', () => {
    assert.equal(effectiveLineCount(3, true), 2);
    assert.equal(effectiveLineCount(3, false), 3);
    assert.equal(effectiveLineCount(1, true), 1);
    assert.equal(effectiveLineCount(0, true), 0);
  });

  it('counts lines of file content with any line ending', () => {
    assert.equal(countLines(''), 0);
    assert.equal(countLines('a'), 1);
    assert.equal(countLines('a\nb\n'), 2);
    assert.equal(countLines('a\r\nb\r\nc'), 3);
    assert.equal(countLines('\n'), 1);
    assert.deepEqual(splitLines('a\r\nb\nc'), ['a', 'b', 'c']);
  });

  it('is 0% without a marker', () => {
    assert.equal(readPercent(undefined, 100), 0);
    assert.equal(readPercent(0, 100), 0);
  });

  it('computes whole percentages', () => {
    assert.equal(readPercent(1, 100), 1);
    assert.equal(readPercent(50, 100), 50);
    assert.equal(readPercent(120, 193), 62);
    assert.equal(readPercent(100, 100), 100);
  });

  it('only shows 100% when the last line is really reached', () => {
    assert.equal(readPercent(199, 200), 99);
    assert.equal(readPercent(999, 1000), 99);
    assert.equal(readPercent(1000, 1000), 100);
  });

  it('caps a marker beyond the end of the file at 100%', () => {
    assert.equal(readPercent(500, 100), 100);
  });

  it('treats an empty file with a marker as fully read', () => {
    assert.equal(readPercent(1, 0), 100);
  });

  it('draws a progress bar of fixed width', () => {
    assert.equal(progressBar(0), '▱▱▱▱▱▱▱▱▱▱');
    assert.equal(progressBar(62), '▰▰▰▰▰▰▱▱▱▱');
    assert.equal(progressBar(100), '▰▰▰▰▰▰▰▰▰▰');
    assert.equal(progressBar(250, 4), '▰▰▰▰');
    assert.equal(progressBar(-5, 4), '▱▱▱▱');
  });

  it('truncates long text and marks multi-line text', () => {
    assert.equal(truncate('short', 20), 'short');
    assert.equal(truncate('a'.repeat(30), 10), 'a'.repeat(9) + '…');
    assert.equal(truncate('first line\nsecond line', 40), 'first line …');
    assert.equal(truncate('  padded  ', 40), 'padded');
  });

  it('formats line ranges', () => {
    assert.equal(formatLineRange(12, 12), 'L12');
    assert.equal(formatLineRange(12, 18), 'L12–18');
  });

  it('formats relative times', () => {
    const now = new Date('2026-06-15T12:00:00.000Z');
    assert.equal(formatRelativeTime('2026-06-15T11:59:50.000Z', now), 'just now');
    assert.equal(formatRelativeTime('2026-06-15T11:55:00.000Z', now), '5 min ago');
    assert.equal(formatRelativeTime('2026-06-15T09:00:00.000Z', now), '3 hours ago');
    assert.equal(formatRelativeTime('2026-06-14T10:00:00.000Z', now), 'yesterday');
    assert.equal(formatRelativeTime('2026-06-10T12:00:00.000Z', now), '5 days ago');
    assert.equal(formatRelativeTime('2026-01-02T12:00:00.000Z', now), '2026-01-02');
    assert.equal(formatRelativeTime('', now), '');
    assert.equal(formatRelativeTime('garbage', now), '');
  });
});
