// Recherche d'infos d'albums : MusicBrainz + Cover Art Archive (gratuits, sans clé).
const MB = "https://musicbrainz.org/ws/2";
const CAA = "https://coverartarchive.org";

export const GENRES = [
  "Rock", "Pop", "Jazz", "Emo", "Punk", "Metal", "Hip-hop", "Électro", "Country", "Folk",
  "Soul / Funk", "R&B", "Blues", "Reggae", "Indie", "Classique", "BO de film", "Chanson française", "Variété"
];

// Ordre important : le premier motif qui correspond l'emporte.
const GENRE_RULES = [
  [/emo|screamo|midwest/, "Emo"],
  [/hip.?hop|rap|trap/, "Hip-hop"],
  [/metal|grindcore|doom/, "Metal"],
  [/punk|hardcore/, "Punk"],
  [/jazz|bebop|swing|bossa/, "Jazz"],
  [/country|bluegrass|americana/, "Country"],
  [/folk|singer.songwriter/, "Folk"],
  [/soul|funk|disco|motown/, "Soul / Funk"],
  [/r&b|rnb|rhythm and blues|contemporary r&b/, "R&B"],
  [/blues/, "Blues"],
  [/reggae|ska|dub\b|dancehall/, "Reggae"],
  [/electro|techno|house|ambient|edm|synth|trip.hop|idm|drum and bass|dance/, "Électro"],
  [/classical|baroque|opera|orchestral|symphon/, "Classique"],
  [/soundtrack|score|film/, "BO de film"],
  [/chanson|french pop|variété/, "Chanson française"],
  [/indie|shoegaze|lo.fi|post.rock|math rock/, "Indie"],
  [/rock|grunge|psychedelic/, "Rock"],
  [/pop/, "Pop"],
];

export function genreFromTags(tags = []) {
  const sorted = [...tags].sort((a, b) => (b.count || 0) - (a.count || 0)).map(t => (t.name || t).toLowerCase());
  for (const tag of sorted) {
    for (const [re, g] of GENRE_RULES) if (re.test(tag)) return g;
  }
  return "";
}

let lastCall = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function mbFetch(path, attempt = 0) {
  // MusicBrainz limite à ~1 requête/seconde.
  const wait = Math.max(0, lastCall + 1100 - Date.now());
  lastCall = Date.now() + wait;
  if (wait) await sleep(wait);
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${MB}${path}${sep}fmt=json`, { headers: { Accept: "application/json" } });
  // 503 = serveur saturé ou limite dépassée : on réessaie en attendant un peu plus à chaque fois.
  if (res.status === 503 && attempt < 4) { await sleep(1500 * (attempt + 1)); return mbFetch(path, attempt + 1); }
  if (!res.ok) throw new Error(`MusicBrainz ${res.status}`);
  return res.json();
}

const q = s => `"${String(s).replace(/["\\]/g, " ").trim()}"`;

export function coverUrl(releaseGroupId, size = 500) {
  return `${CAA}/release-group/${releaseGroupId}/front-${size}`;
}
export function releaseCoverUrl(releaseId, size = 500) {
  return `${CAA}/release/${releaseId}/front-${size}`;
}

// Cherche les albums correspondants et renvoie des candidats de pochette.
export async function searchAlbums(artist, title) {
  const parts = [];
  if (title) parts.push(`releasegroup:${q(title)}`);
  if (artist) parts.push(`artist:${q(artist)}`);
  const data = await mbFetch(`/release-group?query=${encodeURIComponent(parts.join(" AND "))}&limit=12`);
  return (data["release-groups"] || []).map(rg => ({
    mbid: rg.id,
    title: rg.title,
    artist: (rg["artist-credit"] || []).map(c => c.name + (c.joinphrase || "")).join("").trim(),
    year: (rg["first-release-date"] || "").slice(0, 4),
    type: rg["primary-type"] || "",
    genre: genreFromTags(rg.tags),
    cover: coverUrl(rg.id, 250),
    coverLarge: coverUrl(rg.id, 500),
    score: rg.score || 0,
  }));
}

// Recherche par code-barres dans MusicBrainz (secours si Discogs indisponible).
export async function mbByBarcode(barcode) {
  const data = await mbFetch(`/release?query=barcode:${encodeURIComponent(barcode)}&limit=5`);
  return (data.releases || []).map(r => ({
    source: "musicbrainz",
    mbid: r["release-group"]?.id,
    title: r.title,
    artist: (r["artist-credit"] || []).map(c => c.name + (c.joinphrase || "")).join("").trim(),
    year: (r.date || "").slice(0, 4),
    label: r["label-info"]?.[0]?.label?.name || "",
    barcode: r.barcode || barcode,
    format: (r.media || []).map(m => m.format).filter(Boolean).join(", "),
    cover: releaseCoverUrl(r.id, 250),
    coverLarge: releaseCoverUrl(r.id, 500),
    genre: genreFromTags(r.tags || r["release-group"]?.tags),
  }));
}

