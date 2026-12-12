import type { SearchEngineId } from './canvas-types.js';

/**
 * Smart URL or search query resolver (Tabula OmniBar semantics).
 * - Valid URLs / hostnames / localhost -> normalized http(s) URL
 * - Free-form search terms -> Google or Bing (Edge) search URL
 */

export interface ResolvedNavigation {
  url: string;
  isSearch: boolean;
  displayTitle: string;
}

const SEARCH_BASES: Record<SearchEngineId, { name: string; base: string; home: string }> = {
  google: {
    name: 'Google',
    base: 'https://www.google.com/search?q=',
    home: 'https://www.google.com/',
  },
  bing: {
    name: 'Bing',
    base: 'https://www.bing.com/search?q=',
    home: 'https://www.bing.com/',
  },
};

const IPV4_OR_LOCALHOST = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(\/.*)?$/i;
const DOMAIN_LIKE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d+)?(\/.*)?$/i;

export function resolveUrlOrSearch(
  rawInput: string,
  engine: SearchEngineId = 'google',
): ResolvedNavigation {
  const meta = SEARCH_BASES[engine] ?? SEARCH_BASES.google;
  const input = rawInput.trim();
  if (!input) {
    return {
      url: meta.home,
      isSearch: false,
      displayTitle: meta.name,
    };
  }

  if (/^https?:\/\//i.test(input)) {
    try {
      const parsed = new URL(input);
      const host = parsed.hostname;
      if (host === 'localhost' || host.includes('.') || host.includes(':')) {
        return {
          url: parsed.toString(),
          isSearch: false,
          displayTitle: host,
        };
      }
    } catch {
      // Fall through to search
    }
  }

  if (!/\s/.test(input) && IPV4_OR_LOCALHOST.test(input)) {
    return {
      url: `http://${input}`,
      isSearch: false,
      displayTitle: input.split('/')[0],
    };
  }

  if (!/\s/.test(input) && DOMAIN_LIKE.test(input)) {
    return {
      url: `https://${input}`,
      isSearch: false,
      displayTitle: input.split('/')[0],
    };
  }

  return {
    url: `${meta.base}${encodeURIComponent(input)}`,
    isSearch: true,
    displayTitle: `${meta.name}: ${input}`,
  };
}
