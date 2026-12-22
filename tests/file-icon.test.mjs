import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileIcon } from '../client/src/fileIcon.ts';

test('chooses a file icon by its case-insensitive final extension', () => {
  for (const [name, expected] of [
    ['letter.docx', 'document'], ['notes.TXT', 'document'],
    ['budget.xlsx', 'spreadsheet'], ['sales.csv', 'spreadsheet'],
    ['report.PDF', 'pdf'], ['photo.jpeg', 'image'], ['art.svg', 'image'],
    ['archive.pdf.zip', 'file'], ['README', 'file'], ['.pdf', 'file'],
  ]) {
    assert.equal(fileIcon(name), expected, name);
  }
});
