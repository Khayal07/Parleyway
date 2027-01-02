// OSM wikipedia tagı ("it:Fontana di Trevi") → Wikipedia REST summary thumbnail URL-i.
// CORS açıqdır; nəticələr modul səviyyəsində cache-lənir, xəta → null.
const cache = new Map<string, Promise<string | null>>();

/** The article the photo stands in: there one finds who took it and under which licence. */
export const wikiPage = (wiki: string) => {
  const [, lang, title] = wiki.match(/^([^:]+):(.+)$/)!;
  return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
};

export function getThumb(wiki: string): Promise<string | null> {
  if (!cache.has(wiki)) {
    cache.set(wiki, fetchThumb(wiki));
  }
  return cache.get(wiki)!;
}

async function fetchThumb(wiki: string): Promise<string | null> {
  const sep = wiki.indexOf(":");
  if (sep < 1) return null;
  const lang = wiki.slice(0, sep);
  // The tag comes from map data: only a real language code may become part of a hostname
  if (!/^[a-z]{2,3}(-[a-z]{2,8})?$/.test(lang)) return null;
  const title = wiki.slice(sep + 1).replace(/ /g, "_");
  try {
    const resp = await fetch(
      `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`,
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    return data.thumbnail?.source ?? null;
  } catch {
    return null;
  }
}
