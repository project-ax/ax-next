import { describe, expect, it } from 'vitest';
import {
  cleanImageVolumePath,
  ImageVolumesInputSchema,
  ImageVolumesOutputSchema,
  MAX_IMAGE_VOLUME_PATHS,
} from '../index.js';

// TASK-1275 — the `sandbox:image-volumes` contract. containerd skips an image
// volume only when a mount sits at its exact cleaned path, so every path that
// crosses this hook must already be in that cleaned form, and must never name
// `/` or a kernel filesystem.

describe('cleanImageVolumePath', () => {
  it.each([
    ['/data', '/data'],
    ['/data/', '/data'],
    ['//var//lib/postgresql/', '/var/lib/postgresql'],
    ['/etc/kafka/secrets', '/etc/kafka/secrets'],
    ['/' + 'a'.repeat(255), '/' + 'a'.repeat(255)],
    // Only a whole `proc`, `sys` or `dev` first segment is refused.
    ['/devdata/x', '/devdata/x'],
  ])('cleans %j to %j', (raw, want) => expect(cleanImageVolumePath(raw)).toBe(want));

  it.each([
    '', '/', '//', 'data', 'data/x',
    '/proc', '/proc/1', '/sys/fs', '/dev/shm', '//proc/1',
    '/a/./b', '/a/../b', '/..', '/data/.',
    '/a\nb', '/a\u0000b', '/a\u001fb', '/a\u007fb',
    '/' + 'a'.repeat(256),
  ])('refuses %j', (raw) => expect(cleanImageVolumePath(raw)).toBeNull());

  it('refuses a non-string', () => {
    for (const raw of [undefined, null, 42, ['/data'], { toString: () => '/data' }]) {
      expect(cleanImageVolumePath(raw as unknown as string)).toBeNull();
    }
  });
});

describe('ImageVolumesOutputSchema', () => {
  const accepts = (paths: unknown) => ImageVolumesOutputSchema.safeParse({ paths }).success;
  const distinct = (n: number) => Array.from({ length: n }, (_, i) => `/v${i}`);

  it('accepts no folders, and clean distinct ones', () => {
    expect(accepts([])).toBe(true);
    expect(accepts(['/data', '/data/configdb'])).toBe(true);
  });

  it('refuses a folder not in cleaned form, or one we will not cover', () => {
    expect(accepts(['/data/'])).toBe(false);
    expect(accepts(['/proc/1'])).toBe(false);
  });

  it('refuses the same folder twice', () => {
    expect(accepts(['/data', '/data'])).toBe(false);
  });

  it('takes at most 16 folders, the cap a provider stops at', () => {
    expect(accepts(distinct(16))).toBe(true);
    expect(accepts(distinct(17))).toBe(false);
    expect(accepts(distinct(MAX_IMAGE_VOLUME_PATHS))).toBe(true);
    expect(accepts(distinct(MAX_IMAGE_VOLUME_PATHS + 1))).toBe(false);
  });

  it('refuses any other field, and a missing paths', () => {
    expect(ImageVolumesOutputSchema.safeParse({ paths: [], extra: 1 }).success).toBe(false);
    expect(ImageVolumesOutputSchema.safeParse({}).success).toBe(false);
  });
});

describe('ImageVolumesInputSchema', () => {
  const accepts = (input: unknown) => ImageVolumesInputSchema.safeParse(input).success;
  const DIGEST = '@sha256:' + 'a'.repeat(64);

  it('accepts a digest-pinned image, with or without a tag', () => {
    expect(accepts({ image: 'postgres' + DIGEST })).toBe(true);
    expect(accepts({ image: 'docker.io/library/postgres:17' + DIGEST })).toBe(true);
  });

  it('refuses a tag alone, an uppercase-hex digest, and any other field', () => {
    expect(accepts({ image: 'postgres:17' })).toBe(false);
    expect(accepts({ image: 'postgres@sha256:' + 'A'.repeat(64) })).toBe(false);
    expect(accepts({ image: 'postgres' + DIGEST, platform: 'linux/amd64' })).toBe(false);
  });

  it('takes an image of at most 255 characters (the registry reader\'s own cap)', () => {
    const ofLength = (n: number) => 'r'.repeat(n - DIGEST.length) + DIGEST;
    expect(accepts({ image: ofLength(255) })).toBe(true);
    expect(accepts({ image: ofLength(256) })).toBe(false);
  });
});
