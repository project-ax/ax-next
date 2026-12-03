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
  // name, so the title alone names the file, and the title is the agent's. Whatever extension it ends in is what the
  // file system opens the file by: one that ends like a web page would run from disk as the agent wrote it, past the
  // guard-page copy every HTML artifact downloads as (TASK-1287), and `.hta`, `.url` or `.exe` would do worse. A list
  // of the dangerous ones is never complete, so any extension gets `.bin` (default deny) except a few that only an
  // archive tool, a media player, a macro-free office format or an editor opens, read as a file system keeps the
  // name: case aside, and without the trailing dots and spaces Windows (and a browser saving the file) drops.
  it.each([
    ['x.html', 'x.html.bin'],
    ['x.HTML.', 'x.HTML..bin'],
    ['x.htm ', 'x.htm .bin'],
    ['Q3 report.Html . .', 'Q3 report.Html . ..bin'],
    ['.html', '.html.bin'],
    ['x.EXE.', 'x.EXE..bin'],
    ...['htm', 'xhtml', 'xht', 'shtml', 'svg', 'svgz', 'xml', 'xsl', 'xslt', 'mht', 'mhtml'].map((ext): [string, string] => [
      `Q3 report.${ext}`,
      `Q3 report.${ext}.bin`,
    ]),
    // Not only what a browser runs: what the OS runs or follows, and what no list would think of next.
    ...['hta', 'webarchive', 'shtm', 'xhtm', 'url', 'webloc', 'js', 'jse', 'vbs', 'wsf', 'bat', 'cmd', 'ps1', 'exe', 'scr', 'lnk', 'command'].map(
      (ext): [string, string] => [`x.${ext}`, `x.${ext}.bin`],
    ),
    // Close to a kept one is not kept: the macro formats beside pptx, scripts beside the code that is kept.
    ...['pptm', 'docm', 'xlsm', 'py', 'sh'].map((ext): [string, string] => [`x.${ext}`, `x.${ext}.bin`]),
    // An archive is not inert: opening one extracts files the agent named and wrote, an `.html`, a `.command` or an
    // app among them, and Safari opens a downloaded zip by itself.
    ['data.zip', 'data.zip.bin'],
    ['X.ZIP', 'X.ZIP.bin'],
    ['data.zip.', 'data.zip..bin'],
    ['site.html.zip', 'site.html.zip.bin'],
    ['x.tar', 'x.tar.bin'],
    ['x.tar.gz', 'x.tar.gz.bin'],
    ['x.tgz', 'x.tgz.bin'],
    ['x.html.gz', 'x.html.gz.bin'],
    // Nor is a notebook: it carries HTML and script outputs, and not every viewer holds them back.
    ['analysis.ipynb', 'analysis.ipynb.bin'],
    ['Analysis.IPYNB', 'Analysis.IPYNB.bin'],
    // ...and ordinary ones nobody listed: an unknown type's own extension is not ours to vouch for.
    ['notes.txt', 'notes.txt.bin'],
    ['page.html5', 'page.html5.bin'],
    ['archive.html_', 'archive.html_.bin'],
  ])('an unknown type titled %j, which names an extension that is not kept, downloads as %j', (title, name) => {
    expect(downloadFilename(title, '')).toBe(name);
  });

  it.each([
    'Q3 report',
    'xhtml',
    // What follows the last dot holds a space or a slash, so it is not an extension.
    'page.ht ml',
    'v1.2/final',
    // Already `.bin`, in any case and as a file system keeps it.
    'report.bin',
    'report.BIN',
    'report.bin. ',
    // The inert ones an agent makes every day: a deck, audio and video, code, data.
    'deck.pptx',
    'clip.mp4',
    'DECK.PPTX',
    'clip.mp4.',
    ...['pptx', 'mp4', 'm4a', 'mp3', 'wav', 'ogg', 'webm', 'mov', 'go', 'rs', 'parquet'].map((ext) => `file.${ext}`),
  ])('an unknown type titled %j, which names no extension, .bin or a kept one, downloads as its title', (title) => {
    expect(downloadFilename(title, '')).toBe(title);
  });

  it('a type we know names the file whatever its title says', () => {
    expect(downloadFilename('x.html', 'TXT')).toBe('x.html.txt');
    expect(downloadFilename('x.svg', 'MD')).toBe('x.svg.md');
    expect(downloadFilename('x.html', 'HTML')).toBe('x.html');
  });
});
