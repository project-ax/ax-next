import { describe, expect, it } from 'vitest';
import { isFileDownloadLink } from '../file-download-links';

/**
 * Which links in an agent's reply are file downloads. Chat draws those as
 * chips from the persisted attachments, so the reply text hides them
 * (`hideLink` on the package `Markdown`). The predicate sees the RAW url,
 * before the package's URL allowlist blanks an `ax://` href.
 */
describe('isFileDownloadLink', () => {
  it('is true for an artifact link in any case, and for the files route with or without a query or fragment', () => {
    for (const url of ['ax://artifact/abc', 'AX://ARTIFACT/abc', '/api/files', '/api/files?x=1', '/api/files#a']) {
      expect(isFileDownloadLink(url), url).toBe(true);
    }
  });

  it('is false for a longer path, another origin and another ax:// kind', () => {
    for (const url of ['/api/filesystem', 'https://x.test/api/files', 'ax://other/1']) {
      expect(isFileDownloadLink(url), url).toBe(false);
    }
  });
});
