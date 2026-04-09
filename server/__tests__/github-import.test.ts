import { describe, it, expect } from 'vitest';
import { parseManifestUrl, parseRepoSpec } from '../src/services/github-import.js';

describe('parseManifestUrl', () => {
  it('parses main branch at repo root', () => {
    const ref = parseManifestUrl(
      'https://raw.githubusercontent.com/owner/repo/main/floom.json',
    );
    expect(ref).toEqual({
      owner: 'owner',
      name: 'repo',
      branch: 'main',
      subPath: '',
    });
  });

  it('parses master branch at repo root', () => {
    const ref = parseManifestUrl(
      'https://raw.githubusercontent.com/owner/repo/master/floom.json',
    );
    expect(ref).toEqual({
      owner: 'owner',
      name: 'repo',
      branch: 'master',
      subPath: '',
    });
  });

  it('parses main branch with a single-level subdir', () => {
    const ref = parseManifestUrl(
      'https://raw.githubusercontent.com/owner/repo/main/subdir/floom.json',
    );
    expect(ref).toEqual({
      owner: 'owner',
      name: 'repo',
      branch: 'main',
      subPath: 'subdir',
    });
  });

  it('parses develop branch with a nested subdir', () => {
    const ref = parseManifestUrl(
      'https://raw.githubusercontent.com/owner/repo/develop/subdir/nested/floom.json',
    );
    expect(ref).toEqual({
      owner: 'owner',
      name: 'repo',
      branch: 'develop',
      subPath: 'subdir/nested',
    });
  });

  it('parses the real transcript-analyzer master URL correctly', () => {
    // Regression test: transcript-analyzer uses /master/ not /main/.
    const ref = parseManifestUrl(
      'https://raw.githubusercontent.com/federicodeponte/transcript-analyzer/master/floom.json',
    );
    expect(ref).not.toBeNull();
    expect(ref!.branch).toBe('master');
    expect(ref!.owner).toBe('federicodeponte');
    expect(ref!.name).toBe('transcript-analyzer');
    expect(ref!.subPath).toBe('');
  });

  it('returns null for non-raw.githubusercontent.com URLs', () => {
    expect(parseManifestUrl('https://github.com/owner/repo/blob/main/floom.json')).toBeNull();
  });

  it('returns null when the URL does not end in floom.json', () => {
    expect(
      parseManifestUrl('https://raw.githubusercontent.com/owner/repo/main/README.md'),
    ).toBeNull();
  });

  it('returns null for malformed URLs', () => {
    expect(parseManifestUrl('not a url')).toBeNull();
  });

  it('returns null when path is too short', () => {
    expect(parseManifestUrl('https://raw.githubusercontent.com/owner/repo')).toBeNull();
  });
});

describe('parseRepoSpec', () => {
  it('defaults to main when branch is omitted', () => {
    const ref = parseRepoSpec('owner/repo', undefined, undefined);
    expect(ref.branch).toBe('main');
  });

  it('honours an explicit master branch', () => {
    const ref = parseRepoSpec('owner/repo', 'master', undefined);
    expect(ref.branch).toBe('master');
  });

  it('honours an explicit develop branch with a subPath', () => {
    const ref = parseRepoSpec('owner/repo', 'develop', 'subdir/nested');
    expect(ref.branch).toBe('develop');
    expect(ref.subPath).toBe('subdir/nested');
  });

  it('accepts full GitHub URLs', () => {
    const ref = parseRepoSpec('https://github.com/owner/repo.git', 'main', undefined);
    expect(ref.owner).toBe('owner');
    expect(ref.name).toBe('repo');
  });
});
