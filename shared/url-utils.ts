/**
 * Smart URL or search query resolver (Tabula OmniBar semantics).
 * - Valid URLs / hostnames / localhost -> normalized http(s) URL
 * - Free-form search terms (e.g. "kafka vs rocketmq") -> Google Search URL
 */

export interface ResolvedNavigation {
  url: string;
  isSearch: boolean;
  displayTitle: string;
}

const IPV4_OR_LOCALHOST = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(\/.*)?$/i;
const DOMAIN_LIKE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d+)?(\/.*)?$/i;

export function resolveUrlOrSearch(
  rawInput: string,
  searchEngineBase = 'https://www.google.com/search?q=',
): ResolvedNavigation {
  const input = rawInput.trim();
  if (!input) {
    return {
      url: 'https://www.google.com/',
      isSearch: false,
      displayTitle: 'Google',
    };
  }

  // Already has http:// or https://
  if (/^https?:\/\//i.test(input)) {
    try {
      const parsed = new URL(input);
      // Guard against bare single-label hosts like "https://fsfsd/" unless localhost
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

  // No whitespace and matches localhost / IPv4
  if (!/\s/.test(input) && IPV4_OR_LOCALHOST.test(input)) {
    const url = `http://${input}`;
    return {
      url,
      isSearch: false,
      displayTitle: input.split('/')[0],
    };
  }

  // No whitespace and matches domain.tld (e.g. wikipedia.org, github.com/foo)
  if (!/\s/.test(input) && DOMAIN_LIKE.test(input)) {
    const url = `https://${input}`;
    return {
      url,
      isSearch: false,
      displayTitle: input.split('/')[0],
    };
  }

  // Otherwise treat as a Google search query
  return {
    url: `${searchEngineBase}${encodeURIComponent(input)}`,
    isSearch: true,
    displayTitle: `Google: ${input}`,
  };
}
