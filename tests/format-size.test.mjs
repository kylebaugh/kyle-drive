import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatSize } from '../client/src/formatSize.ts';

test('formats decimal file sizes without losing bigint precision', () => {
  for (const [bytes, expected] of [
    ['0', '0 B'], ['999', '999 B'], ['1000', '1.0 KB'],
    ['1532', '1.5 KB'], ['999950', '1.0 MB'], ['1000000', '1.0 MB'],
    ['1000000000', '1.0 GB'], ['9007199254740993', '9.0 PB'],
    ['9223372036854775807', '9.2 EB'],
  ]) {
    assert.equal(formatSize(bytes), expected);
  }
});
