import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STORAGE_KEY,
  addBookmark,
  formatBookmark,
  generateSlug,
  loadBookmarks,
  normalizeUrl,
  parseBookmarks,
  saveBookmarks,
  type StorageLike,
} from '../src/lib/bookmarks.ts';

function memoryStorage(initial?: string | null): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  if (initial != null) data.set(STORAGE_KEY, initial);
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, String(value)),
  };
}

test('a URL with and without https:// normalises to the same saved value', () => {
  const expected = 'https://www.example.com';
  for (const input of [
    'www.example.com',
    'https://www.example.com',
    '  https://www.example.com/  ',
    'HTTPS://WWW.EXAMPLE.COM',
    '//www.example.com',
  ]) {
    assert.equal(normalizeUrl(input), expected, input);
  }
  assert.equal(normalizeUrl('example.com/path?q=1'), 'https://example.com/path?q=1');
  assert.equal(normalizeUrl('http://example.com'), 'http://example.com');
  assert.equal(normalizeUrl('localhost:4321'), 'https://localhost:4321');

  const list = addBookmark([], 'www.example.com');
  assert.ok(list.ok);
  const again = addBookmark(list.bookmarks, 'https://www.example.com/');
  assert.equal(again.ok, false);
  assert.equal(!again.ok && again.reason, 'duplicate');
});

test('invalid or unsafe input does not normalise', () => {
  for (const input of ['', '   ', 'not a url', 'example', 'javascript:alert(1)', 'ftp://example.com', 42, null]) {
    assert.equal(normalizeUrl(input), null, String(input));
  }
});

test('loading empty, corrupted, legacy, or non-array values recovers instead of throwing', () => {
  const cases: Array<[string, string | null, number]> = [
    ['missing key', null, 0],
    ['empty string', '', 0],
    ['whitespace', '   ', 0],
    ['corrupted JSON', '[{"url": "https://a.com", "slug":', 0],
    ['not JSON at all', 'undefined', 0],
    ['JSON null', 'null', 0],
    ['number', '42', 0],
    ['string', '"https://example.com"', 0],
    ['plain object', '{"url":"https://example.com","slug":"mona-abcd"}', 0],
    ['legacy array of URL strings', '["example.com", "https://github.com"]', 2],
    ['legacy { bookmarks: [...] } wrapper', '{"bookmarks":[{"url":"example.com","slug":"mona-abcd"}]}', 1],
    [
      'mixed valid and malformed entries',
      JSON.stringify([
        { url: 'https://ok.com', slug: 'mona-ok12' },
        { url: 'javascript:alert(1)', slug: 'mona-bad1' },
        { slug: 'mona-nourl' },
        { url: 123, slug: 'mona-num1' },
        null,
        7,
        ['https://nested.com'],
        { url: 'https://ok.com', slug: 'mona-dup1' },
      ]),
      1,
    ],
  ];

  for (const [name, stored, expectedLength] of cases) {
    const storage = memoryStorage(stored);
    let result: ReturnType<typeof loadBookmarks> = [];
    assert.doesNotThrow(() => {
      result = loadBookmarks(storage);
    }, name);
    assert.ok(Array.isArray(result), name);
    assert.equal(result.length, expectedLength, name);
    for (const b of result) {
      assert.deepEqual(Object.keys(b).sort(), ['slug', 'url'], name);
      assert.match(b.slug, /^mona-[0-9A-Za-z]+$/, name);
      assert.equal(normalizeUrl(b.url), b.url, name);
    }
  }
});

test('legacy entries get fresh slugs and invalid/duplicate slugs are regenerated', () => {
  const result = parseBookmarks(
    JSON.stringify([
      'example.com',
      { url: 'https://a.com', slug: 'not-a-mona-slug' },
      { url: 'https://b.com', slug: 'mona-same' },
      { url: 'https://c.com', slug: 'mona-same' },
    ]),
  );
  assert.equal(result.length, 4);
  assert.equal(new Set(result.map((b) => b.slug)).size, 4);
  assert.equal(result[2].slug, 'mona-same');
  assert.notEqual(result[3].slug, 'mona-same');
});

test('loading never throws when storage itself throws or is missing', () => {
  const throwing: StorageLike = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  assert.deepEqual(loadBookmarks(throwing), []);
  assert.deepEqual(loadBookmarks(null), []);
  assert.equal(saveBookmarks(throwing, [{ url: 'https://a.com', slug: 'mona-a' }]), false);
});

test('a saved bookmark formats as "<url> :: <slug>" with the exact separator', () => {
  assert.equal(
    formatBookmark({ url: 'https://www.example.com', slug: 'mona-7fk2' }),
    'https://www.example.com :: mona-7fk2',
  );

  const storage = memoryStorage();
  const added = addBookmark([], 'www.example.com');
  assert.ok(added.ok);
  assert.ok(saveBookmarks(storage, added.bookmarks));
  const [reloaded] = loadBookmarks(storage);
  assert.equal(formatBookmark(reloaded), `https://www.example.com :: ${added.bookmark.slug}`);
  assert.equal(formatBookmark(reloaded).split(' :: ').length, 2);
});

test('slugs are mona- prefixed base62 and unique', () => {
  const slug = generateSlug();
  assert.match(slug, /^mona-[0-9A-Za-z]{4}$/);

  const taken = new Set<string>();
  for (let i = 0; i < 500; i++) taken.add(generateSlug(taken));
  assert.equal(taken.size, 500);

  // A degenerate random source still produces a slug that isn't taken.
  const zero = () => 0;
  assert.equal(generateSlug([], zero), 'mona-0000');
  assert.notEqual(generateSlug(['mona-0000'], zero), 'mona-0000');
});
