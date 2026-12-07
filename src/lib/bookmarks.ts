// Pure bookmark helpers. Nothing in this module touches browser globals at
// import time, so it is safe to load during the static build and in Node tests.
// Storage access only happens through a `Storage`-like object passed in by the
// caller (the client-side <script> in Bookmarks.astro).

export const STORAGE_KEY = 'mona-bookmarks';
export const SLUG_PREFIX = 'mona-';
export const SEPARATOR = ' :: ';

const BASE62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const SLUG_LENGTH = 4;
const MAX_SLUG_LENGTH = 32;
const SLUG_PATTERN = /^mona-[0-9A-Za-z]{1,32}$/;
const MAX_URL_LENGTH = 2048;

export interface Bookmark {
  url: string;
  slug: string;
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/** Returns a random integer in [0, max). */
export type RandomInt = (max: number) => number;

export const defaultRandomInt: RandomInt = (max) => {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    cryptoApi.getRandomValues(buf);
    return buf[0] % max;
  }
  return Math.floor(Math.random() * max);
};

/**
 * Normalises whatever the user typed into a canonical http(s) URL, or returns
 * null if it cannot be a web address. "example.com" and "https://example.com"
 * both become "https://example.com".
 */
export function normalizeUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let value = input.trim();
  if (!value || value.length > MAX_URL_LENGTH || /\s/.test(value)) return null;

  if (value.startsWith('//')) {
    value = `https:${value}`;
  } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    // A bare "host:port" looks like a scheme to URL(), so only skip the
    // https:// prefix when the input already has an explicit "scheme://".
    value = `https://${value}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname;
  if (!host) return null;
  const isIpv6 = host.startsWith('[');
  if (!isIpv6 && host !== 'localhost' && !host.includes('.')) return null;
  if (!isIpv6 && (host.startsWith('.') || host.endsWith('.') || host.includes('..'))) return null;

  let href = parsed.href;
  // Drop the trailing "/" URL() adds to a bare origin so "example.com" and
  // "example.com/" save as the same value.
  if (parsed.pathname === '/' && !parsed.search && !parsed.hash && href.endsWith('/')) {
    href = href.slice(0, -1);
  }
  return href;
}

export function toBase62(value: number): string {
  let n = Math.floor(Math.abs(value));
  if (!Number.isFinite(n)) return '0';
  let out = '';
  do {
    out = BASE62[n % 62] + out;
    n = Math.floor(n / 62);
  } while (n > 0);
  return out;
}

export function isValidSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG_PATTERN.test(value);
}

/** Generates a "mona-xxxx" base62 slug that is not already in `taken`. */
export function generateSlug(
  taken: Iterable<string> = [],
  randomInt: RandomInt = defaultRandomInt,
): string {
  const used = new Set(taken);
  for (let length = SLUG_LENGTH; length <= MAX_SLUG_LENGTH; length++) {
    for (let attempt = 0; attempt < 20; attempt++) {
      let body = '';
      for (let i = 0; i < length; i++) body += BASE62[randomInt(62)];
      const slug = SLUG_PREFIX + body;
      if (!used.has(slug)) return slug;
    }
  }
  // Only reachable with a broken random source; fall back to a counter.
  for (let n = used.size; ; n++) {
    const slug = SLUG_PREFIX + toBase62(n);
    if (!used.has(slug)) return slug;
  }
}

export function formatBookmark(bookmark: Bookmark): string {
  return `${bookmark.url}${SEPARATOR}${bookmark.slug}`;
}

/**
 * Turns an untrusted stored value into a clean list of bookmarks. Never throws.
 * - null / empty / corrupted JSON / non-array values → []
 * - legacy `{ bookmarks: [...] }` wrappers and plain URL strings are migrated
 * - entries without a usable URL are dropped; bad or duplicate slugs are regenerated
 * - duplicate URLs are collapsed to the first occurrence
 */
export function parseBookmarks(raw: unknown, randomInt: RandomInt = defaultRandomInt): Bookmark[] {
  try {
    let data: unknown = raw;
    if (typeof raw === 'string') {
      if (!raw.trim()) return [];
      try {
        data = JSON.parse(raw);
      } catch {
        return [];
      }
    }

    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const wrapped = (data as { bookmarks?: unknown }).bookmarks;
      data = Array.isArray(wrapped) ? wrapped : null;
    }
    if (!Array.isArray(data)) return [];

    const result: Bookmark[] = [];
    const urls = new Set<string>();
    const slugs = new Set<string>();

    for (const entry of data) {
      let rawUrl: unknown;
      let rawSlug: unknown;
      if (typeof entry === 'string') {
        rawUrl = entry;
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        rawUrl = (entry as Record<string, unknown>).url;
        rawSlug = (entry as Record<string, unknown>).slug;
      } else {
        continue;
      }

      const url = normalizeUrl(rawUrl);
      if (!url || urls.has(url)) continue;

      const slug =
        isValidSlug(rawSlug) && !slugs.has(rawSlug) ? rawSlug : generateSlug(slugs, randomInt);
      urls.add(url);
      slugs.add(slug);
      result.push({ url, slug });
    }
    return result;
  } catch {
    // Getters on hostile objects or a broken random source must never crash the app.
    return [];
  }
}

export function loadBookmarks(storage: StorageLike | null | undefined): Bookmark[] {
  if (!storage) return [];
  try {
    return parseBookmarks(storage.getItem(STORAGE_KEY));
  } catch {
    return [];
  }
}

/** Persists bookmarks; returns false instead of throwing when storage is unavailable or full. */
export function saveBookmarks(
  storage: StorageLike | null | undefined,
  bookmarks: Bookmark[],
): boolean {
  if (!storage) return false;
  try {
    const clean = bookmarks.map(({ url, slug }) => ({ url, slug }));
    storage.setItem(STORAGE_KEY, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

export type AddResult =
  | { ok: true; bookmark: Bookmark; bookmarks: Bookmark[] }
  | { ok: false; reason: 'invalid' }
  | { ok: false; reason: 'duplicate'; bookmark: Bookmark };

/** Adds a URL to a list without mutating it. */
export function addBookmark(
  bookmarks: Bookmark[],
  input: unknown,
  randomInt: RandomInt = defaultRandomInt,
): AddResult {
  const url = normalizeUrl(input);
  if (!url) return { ok: false, reason: 'invalid' };
  const existing = bookmarks.find((b) => b.url === url);
  if (existing) return { ok: false, reason: 'duplicate', bookmark: existing };
  const bookmark = { url, slug: generateSlug(bookmarks.map((b) => b.slug), randomInt) };
  return { ok: true, bookmark, bookmarks: [bookmark, ...bookmarks] };
}

export function removeBookmark(bookmarks: Bookmark[], slug: string): Bookmark[] {
  return bookmarks.filter((b) => b.slug !== slug);
}
