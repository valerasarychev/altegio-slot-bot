const ALTEGIO_HOST_RE = /(^|\.)alteg\.io$/i;
const PRIVATE_IPV4_RE = /^(?:127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/;

export type DiscoveredForm = {
  url: string;
  label: string;
};

export function parseUserUrl(text: string): URL | null {
  const explicit = text.match(/https?:\/\/[^\s<>]+/i)?.[0];
  const candidate = explicit ?? text.trim().split(/\s+/)[0];
  if (!candidate) return null;

  try {
    const url = new URL(/^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`);
    if (!isSafePublicHttpUrl(url)) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

export function isSafePublicHttpUrl(url: URL): boolean {
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "80" && url.port !== "443") return false;

  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
  if (PRIVATE_IPV4_RE.test(host)) return false;
  if (host === "::1" || host.startsWith("[")) return false;
  return host.includes(".");
}

export function isAltegioUrl(url: URL): boolean {
  return ALTEGIO_HOST_RE.test(url.hostname);
}

export function isCalendarUrl(url: URL): boolean {
  const order = url.searchParams.get("o") ?? "";
  return (
    isAltegioUrl(url) &&
    /\/personal\/select-time\/?$/i.test(url.pathname) &&
    /m\d+/i.test(order) &&
    /s\d+/i.test(order)
  );
}

export function normalizeCalendarUrl(url: URL): string {
  const copy = new URL(url.toString());
  copy.protocol = "https:";
  copy.hash = "";
  for (const key of [...copy.searchParams.keys()]) {
    if (key !== "o") copy.searchParams.delete(key);
  }
  return copy.toString();
}

export function extractAltegioForms(html: string, baseUrl: URL): DiscoveredForm[] {
  const found = new Map<string, DiscoveredForm>();
  const suppressed = new Set<string>();
  const anchorRe = /<a\b([^>]*?)href\s*=\s*(["'])(.*?)\2([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;

  while ((match = anchorRe.exec(html)) !== null) {
    const rawHref = decodeHtml(match[3]);
    const text = stripTags(match[5]);
    let url: URL;
    try {
      url = new URL(rawHref, baseUrl);
    } catch {
      continue;
    }

    const formUrl = normalizeDiscoveredFormUrl(url);
    if (!formUrl) continue;
    if (/отзыв|review/i.test(text)) {
      suppressed.add(formUrl.toString());
      continue;
    }
    if (text && !/запис|при[её]м|book|appointment|zakaz|заказ|schedule/i.test(text)) continue;

    const normalized = formUrl.toString();
    found.set(normalized, {
      url: normalized,
      label: text.slice(0, 60) || formUrl.hostname,
    });
  }

  const bareRe = /https?:\/\/[a-z0-9-]+\.alteg\.io(?:\/[^\s"'<>]*)?/gi;
  for (const raw of html.match(bareRe) ?? []) {
    try {
      const url = new URL(decodeHtml(raw));
      const formUrl = normalizeDiscoveredFormUrl(url);
      if (!formUrl) continue;
      const normalized = formUrl.toString();
      if (!found.has(normalized) && !suppressed.has(normalized)) {
        found.set(normalized, { url: normalized, label: formUrl.hostname });
      }
    } catch {
      // Ignore malformed occurrences inside scripts or escaped JSON.
    }
  }

  return [...found.values()];
}

function normalizeDiscoveredFormUrl(url: URL): URL | null {
  const host = url.hostname.toLowerCase();
  const directForm = host.match(/^n\d+\.alteg\.io$/);
  const widgetScript = host.match(/^w(\d+)\.alteg\.io$/);

  if (directForm) {
    const copy = new URL(url.toString());
    copy.protocol = "https:";
    copy.hash = "";
    return copy;
  }

  if (widgetScript && /^\/widgetJS\/?$/i.test(url.pathname)) {
    return new URL(`https://n${widgetScript[1]}.alteg.io/`);
  }

  return null;
}

export function extractLikelyInternalPages(html: string, baseUrl: URL, limit = 24): URL[] {
  const candidates = new Map<string, { url: URL; score: number }>();
  const anchorRe = /<a\b[^>]*?href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;

  while ((match = anchorRe.exec(html)) !== null) {
    let url: URL;
    try {
      url = new URL(decodeHtml(match[2]), baseUrl);
    } catch {
      continue;
    }
    if (url.origin !== baseUrl.origin || !isSafePublicHttpUrl(url)) continue;
    if (url.pathname === baseUrl.pathname || /\.(?:jpg|jpeg|png|gif|svg|pdf|zip)$/i.test(url.pathname)) continue;

    url.hash = "";
    url.search = "";
    const text = stripTags(match[3]);
    const haystack = `${url.pathname} ${text}`;
    let score = 0;
    if (/doctor|doctors|врач|lekar/i.test(haystack)) score += 5;
    if (/staff|team|specialist|специалист/i.test(haystack)) score += 4;
    if (/book|appointment|запис|при[её]м|zakaz/i.test(haystack)) score += 6;
    if (/service|uslug|услуг/i.test(haystack)) score += 2;
    if (/contact|kontakt|контакт/i.test(haystack)) score += 1;
    if (score === 0) continue;

    const key = url.toString();
    const previous = candidates.get(key);
    if (!previous || previous.score < score) candidates.set(key, { url, score });
  }

  return [...candidates.values()]
    .sort((a, b) => b.score - a.score || a.url.toString().localeCompare(b.url.toString()))
    .slice(0, limit)
    .map((item) => item.url);
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .trim();
}

function stripTags(value: string): string {
  return decodeHtml(value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).trim();
}
