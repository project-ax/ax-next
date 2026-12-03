import { describe, it, expect } from 'vitest';
import { describeMediaType, downloadFilename, mediaTypeForPath } from '../artifacts/media.js';

// One table drives both directions: a published file's path names its media
// type, and a stored media type names its kind, preview and download extension.
describe('artifact media types', () => {
  it.each([
    ['a/report.html', 'text/html', 'web', 'html', 'HTML'],
    ['page.HTM', 'text/html', 'web', 'html', 'HTML'],
    ['notes.md', 'text/markdown', 'document', 'markdown', 'MD'],
    ['q3.pdf', 'application/pdf', 'document', 'pdf', 'PDF'],
    ['memo.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'document', 'none', 'DOCX'],
    ['readme.txt', 'text/plain', 'document', 'text', 'TXT'],
    ['t.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'spreadsheet', 'none', 'XLSX'],
    ['data.csv', 'text/csv', 'spreadsheet', 'text', 'CSV'],
    ['p.png', 'image/png', 'image', 'image', 'PNG'],
    ['p.jpeg', 'image/jpeg', 'image', 'image', 'JPG'],
    ['c.svg', 'image/svg+xml', 'image', 'image', 'SVG'],
    ['d.json', 'application/json', 'code', 'text', 'JSON'],
    ['x.py', 'text/x-python', 'code', 'text', 'PY'],
    ['x.ts', 'text/x-typescript', 'code', 'text', 'TS'],
    ['c.yml', 'application/yaml', 'code', 'text', 'YAML'],
    ['blob.bin', 'application/octet-stream', 'file', 'none', ''],
    ['Makefile', 'application/octet-stream', 'file', 'none', ''],
    ['.html', 'application/octet-stream', 'file', 'none', ''],
  ])('maps %s', (p, mt, kind, preview, ext) => {
    expect(mediaTypeForPath(p)).toBe(mt);
    expect(describeMediaType(mt)).toEqual({ kind, preview, extension: ext });
  });

  it('describes a media type with parameters or odd case by its bare type', () => {
    expect(describeMediaType('Text/HTML; charset=utf-8')).toEqual({ kind: 'web', preview: 'html', extension: 'HTML' });
    expect(describeMediaType('application/x-unknown')).toEqual({ kind: 'file', preview: 'none', extension: '' });
  });

  it('names downloads from the title plus extension, once', () => {
    expect(downloadFilename('Q3 report', 'PDF')).toBe('Q3 report.pdf');
    expect(downloadFilename('chart.PNG', 'PNG')).toBe('chart.PNG');
    expect(downloadFilename('notes', '')).toBe('notes');
  });

  // A type we don't know (`application/octet-stream`, from `out/report.bin`) has no extension of ours to put on the
  // name, so the title alone names the file, and the title is the agent's. One that ends like a web page would be saved
  // as one, and opened from disk it would run as the agent wrote it, past the guard-page copy every HTML artifact
  // downloads as (TASK-1287). So it gets `.bin`, read as a file system keeps the name: case aside, and with the
  // trailing dots and spaces Windows (and a browser saving the file) drops.
  it.each([
    ['x.html', 'x.html.bin'],
    ['x.HTML.', 'x.HTML..bin'],
    ['x.htm ', 'x.htm .bin'],
    ['Q3 report.Html . .', 'Q3 report.Html . ..bin'],
    ['.html', '.html.bin'],
    ...['htm', 'xhtml', 'xht', 'shtml', 'svg', 'svgz', 'xml', 'xsl', 'xslt', 'mht', 'mhtml'].map((ext): [string, string] => [
      `Q3 report.${ext}`,
      `Q3 report.${ext}.bin`,
    ]),
  ])('an unknown type titled %j, which a browser would run, downloads as %j', (title, name) => {
    expect(downloadFilename(title, '')).toBe(name);
  });

  it.each([
    'Q3 report',
    'report.bin',
    'notes.txt',
    'site.html.zip',
    'xhtml',
    'page.html5',
    'page.htmlx',
    'archive.html_',
    'page.ht ml',
  ])('an unknown type titled %j, which no browser runs, downloads as its title', (title) => {
    expect(downloadFilename(title, '')).toBe(title);
  });

  it('a type we know names the file whatever its title says', () => {
    expect(downloadFilename('x.html', 'TXT')).toBe('x.html.txt');
    expect(downloadFilename('x.svg', 'MD')).toBe('x.svg.md');
    expect(downloadFilename('x.html', 'HTML')).toBe('x.html');
  });
});
