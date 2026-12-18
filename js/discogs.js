// API Discogs (gratuite avec un jeton personnel) : pressages, couleurs, éditions, prix, popularité.
import { genreFromTags } from "./lookup.js";

const API = "https://api.discogs.com";

// Discogs autorise 60 requêtes par minute : on espace les appels.
let minGap = 1000, nextAt = 0;
export function setMinGap(ms) { minGap = ms; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function dg(path, token, attempt = 0, method = "GET") {
  const wait = Math.max(0, nextAt - Date.now());
  nextAt = Date.now() + wait + minGap;
  if (wait) await sleep(wait);
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${API}${path}${token ? `${sep}token=${encodeURIComponent(token)}` : ""}`, { method });
  if (method !== "GET") {
    if (res.status === 401) throw new Error("Jeton Discogs invalide");
    if (res.status === 429 && attempt < 2) { await sleep(minGap ? 15000 : 10); return dg(path, token, attempt + 1, method); }
    if (!res.ok) throw new Error(`Discogs ${res.status}`);
    return res.status === 204 ? {} : res.json().catch(() => ({}));
  }
  if (res.status === 401) throw new Error("Jeton Discogs invalide");
  if (res.status === 429 && attempt < 2) { await sleep(minGap ? 15000 : 10); return dg(path, token, attempt + 1); }
  if (res.status === 429) throw new Error("Trop de requêtes Discogs, réessaie dans une minute");
  if (!res.ok) throw new Error(`Discogs ${res.status}`);
  return res.json();
}

function splitTitle(t = "") {
  const i = t.indexOf(" - ");
  return i > 0 ? { artist: t.slice(0, i).replace(/\s*\(\d+\)$/, ""), title: t.slice(i + 3) } : { artist: "", title: t };
}

function genreOf(genres = [], styles = []) {
  return genreFromTags([...styles, ...genres].map((name, i) => ({ name, count: 100 - i }))) || "";
}

const COLOR_WORDS = /(black|white|red|blue|green|yellow|orange|pink|purple|violet|clear|transparent|translucent|gold|silver|grey|gray|brown|marbled|splatter|swirl|smoke|bone|cream|coke bottle|picture disc|neon|glow|colou?red)/i;

const FR = {
  black: "noir", white: "blanc", red: "rouge", blue: "bleu", green: "vert", yellow: "jaune", orange: "orange", pink: "rose",
  purple: "violet", violet: "violet", clear: "transparent", transparent: "transparent", translucent: "translucide", gold: "or",
  silver: "argent", grey: "gris", gray: "gris", brown: "marron", marbled: "marbré", splatter: "splatter", swirl: "swirl",
  smoke: "fumé", bone: "os", cream: "crème", "coke bottle": "vert bouteille", "picture disc": "picture disc", neon: "néon",
  glow: "phosphorescent", colored: "couleur", coloured: "couleur"
};
export function translateColor(s = "") {
  return s.replace(/\b(coke bottle|picture disc|[a-z]+)\b/gi, w => FR[w.toLowerCase()] ?? w).replace(/^\w/, c => c.toUpperCase());
}

// Recherche par code-barres : renvoie les pressages correspondants (format vinyle en priorité).
export async function searchByBarcode(barcode, token) {
  const clean = String(barcode).replace(/\D/g, "");
  const data = await dg(`/database/search?barcode=${clean}&type=release&per_page=10`, token);
  const res = (data.results || []).map(r => ({
    source: "discogs",
    discogsId: r.id,
    ...splitTitle(r.title),
    year: r.year ? String(r.year) : "",
    label: (r.label || [])[0] || "",
    format: (r.format || []).join(", "),
    isVinyl: (r.format || []).some(f => /vinyl|lp/i.test(f)),
    genre: genreOf(r.genre, r.style),
    cover: r.thumb || r.cover_image || "",
    coverLarge: r.cover_image || r.thumb || "",
    barcode: clean,
    have: r.community?.have ?? null,
    want: r.community?.want ?? null,
  }));
  return res.sort((a, b) => (b.isVinyl - a.isVinyl));
}

// Recherche texte (artiste + album) côté Discogs.
export async function searchByText(artist, title, token) {
  const p = new URLSearchParams({ type: "release", format: "Vinyl", per_page: "10" });
  if (artist) p.set("artist", artist);
  if (title) p.set("release_title", title);
  const data = await dg(`/database/search?${p}`, token);
  return (data.results || []).map(r => ({
    source: "discogs", discogsId: r.id, ...splitTitle(r.title), year: r.year ? String(r.year) : "",
    label: (r.label || [])[0] || "", format: (r.format || []).join(", "), genre: genreOf(r.genre, r.style),
    cover: r.thumb || "", coverLarge: r.cover_image || "", have: r.community?.have ?? null, want: r.community?.want ?? null,
  }));
}

// Note de rareté de 1 à 5 à partir de l'offre et de la demande Discogs.
export function rarityScore({ have, want, numForSale, limited }) {
  if (have == null) return null; // pas de données Discogs : pas de note devinée
  let s = 1;
  if (have < 2000) s++;
  if (have < 500) s++;
  if (want != null && have > 0 && want / have > 1.5) s++;
  if (limited) s++;
  if (numForSale != null && numForSale < 5) s++;
  return Math.max(1, Math.min(5, s));
}

// Détail complet d'un pressage : couleur, édition limitée, prix, rareté.
export const CONDITIONS = [
  ["M", "Mint (M)"], ["NM", "Near Mint (NM or M-)"], ["VG+", "Very Good Plus (VG+)"], ["VG", "Very Good (VG)"],
  ["G+", "Good Plus (G+)"], ["G", "Good (G)"], ["F", "Fair (F)"], ["P", "Poor (P)"],
];
export const CONDITION_LABELS = { M: "Neuf (M)", NM: "Quasi neuf (NM)", "VG+": "Très bon (VG+)", VG: "Bon (VG)", "G+": "Correct (G+)", G: "Usé (G)", F: "Abîmé (F)", P: "Très abîmé (P)" };

export async function releaseDetails(id, token, condition = "VG+") {
  const r = await dg(`/releases/${id}?curr_abbr=EUR`, token);
  const vinylFormats = (r.formats || []).filter(f => /vinyl/i.test(f.name)) || [];
  const formats = vinylFormats.length ? vinylFormats : (r.formats || []);
  const texts = formats.map(f => f.text).filter(Boolean);
  const descriptions = formats.flatMap(f => f.descriptions || []);
  const colorText = texts.find(t => COLOR_WORDS.test(t)) || "";
  const limited = descriptions.some(d => /limited|numbered/i.test(d)) || /limited|numbered|\/\d{2,5}\b/i.test(texts.join(" "));
  let price = null;
  try {
    const st = await dg(`/marketplace/stats/${id}?curr_abbr=EUR`, token);
    if (st.lowest_price?.value != null) price = { value: st.lowest_price.value, currency: st.lowest_price.currency };
    r.num_for_sale = st.num_for_sale ?? r.num_for_sale;
  } catch { /* stats indisponibles */ }
  let suggested = null;
  try {
    const ps = await dg(`/marketplace/price_suggestions/${id}`, token);
    const label = (CONDITIONS.find(c => c[0] === condition) || CONDITIONS[2])[1];
    const vgp = ps[label] || ps["Very Good Plus (VG+)"];
    if (vgp?.value) suggested = { value: Math.round(vgp.value * 100) / 100, currency: vgp.currency, label: ps[label] ? condition : "VG+" };
  } catch { /* nécessite un profil vendeur : facultatif */ }
  const have = r.community?.have ?? null;
  const want = r.community?.want ?? null;
  const artist = (r.artists || []).map(a => a.name.replace(/\s*\(\d+\)$/, "") + (a.join ? ` ${a.join} ` : "")).join("").replace(/\s+/g, " ").trim();
  const img = (r.images || []).find(i => i.type === "primary") || (r.images || [])[0];
  return {
    discogsId: r.id,
    artist,
    title: r.title,
    year: r.year ? String(r.year) : "",
    label: r.labels?.[0]?.name?.replace(/\s*\(\d+\)$/, "") || "",
    genre: genreOf(r.genres, r.styles),
    color: colorText ? translateColor(colorText) : "Noir",
    limited,
    edition: [...descriptions, ...texts].join(", "),
    price: suggested?.currency === "EUR" ? suggested.value : (price?.currency === "EUR" ? price.value : (suggested?.value ?? price?.value ?? null)),
    priceKind: suggested ? `suggéré (${suggested.label})` : price ? "le moins cher en vente" : "",
    lowest: price?.value ?? null,
    lowestCurrency: price?.currency ?? null,
    numForSale: r.num_for_sale ?? null,
    have, want,
    rarity: rarityScore({ have, want, numForSale: r.num_for_sale, limited }),
    coverLarge: img?.uri || "",
    barcode: (r.identifiers || []).find(i => i.type === "Barcode")?.value?.replace(/\D/g, "") || "",
    url: r.uri || `https://www.discogs.com/release/${r.id}`,
  };
}

// Infos de base d'un disque Discogs (collection ou wantlist), sans appel supplémentaire.
export function fromBasicInfo(b, extra = {}) {
  const formats = b.formats || [];
  const vinyl = formats.filter(f => /vinyl/i.test(f.name));
  const fs = vinyl.length ? vinyl : formats;
  const texts = fs.map(f => f.text).filter(Boolean);
  const descriptions = fs.flatMap(f => f.descriptions || []);
  const colorText = texts.find(t => COLOR_WORDS.test(t)) || "";
  return {
    discogsId: b.id,
    artist: (b.artists || []).map(a => a.name.replace(/\s*\(\d+\)$/, "") + (a.join ? ` ${a.join} ` : "")).join("").replace(/\s+/g, " ").trim(),
    title: b.title,
    year: b.year ? String(b.year) : "",
    label: b.labels?.[0]?.name?.replace(/\s*\(\d+\)$/, "") || "",
    genre: genreOf(b.genres, b.styles),
    color: colorText ? translateColor(colorText) : "Noir",
    limited: descriptions.some(d => /limited|numbered/i.test(d)),
    edition: [...descriptions, ...texts].join(", "),
    cover: b.cover_image && !/spacer\.gif/.test(b.cover_image) ? b.cover_image : (b.thumb || ""),
    discogsUrl: `https://www.discogs.com/release/${b.id}`,
    ...extra,
  };
}

async function allPages(path, token, key, onProgress) {
  const out = [];
  for (let page = 1; page <= 50; page++) {
    const d = await dg(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`, token);
    out.push(...(d[key] || []));
    onProgress?.(out.length, d.pagination?.items ?? out.length);
    if (!d.pagination || page >= d.pagination.pages) break;
  }
  return out;
}

// Importe la collection (dossier « All ») et la wantlist du compte lié au jeton.
export async function fetchDiscogsAccount(token, onProgress) {
  const me = await dg("/oauth/identity", token);
  const u = encodeURIComponent(me.username);
  const col = await allPages(`/users/${u}/collection/folders/0/releases`, token, "releases", (n, t) => onProgress?.(`Collection : ${n}/${t}`));
  const wants = await allPages(`/users/${u}/wants`, token, "wants", (n, t) => onProgress?.(`Wantlist : ${n}/${t}`));
  return {
    username: me.username,
    collection: col.map(r => fromBasicInfo(r.basic_information, { list: "collection", boughtAt: (r.date_added || "").slice(0, 10) })),
    wishlist: wants.map(r => fromBasicInfo(r.basic_information, { list: "wishlist" })),
  };
}

/* ---------- Envoi vers Discogs ---------- */
export async function discogsIdentity(token) { return (await dg("/oauth/identity", token)).username; }

// Identifiants déjà présents sur le compte (collection, tous dossiers, et wantlist).
export async function discogsAccountIds(token, username, onProgress) {
  const u = encodeURIComponent(username);
  const col = await allPages(`/users/${u}/collection/folders/0/releases`, token, "releases", (n, t) => onProgress?.(`Lecture de ta collection Discogs : ${n}/${t}`));
  const wants = await allPages(`/users/${u}/wants`, token, "wants", (n, t) => onProgress?.(`Lecture de ta wantlist Discogs : ${n}/${t}`));
  return { collection: new Set(col.map(r => r.id ?? r.basic_information?.id)), wants: new Set(wants.map(r => r.id ?? r.basic_information?.id)) };
}
export const addToDiscogsCollection = (token, username, id) => dg(`/users/${encodeURIComponent(username)}/collection/folders/1/releases/${id}`, token, 0, "POST");
export const addToDiscogsWantlist = (token, username, id) => dg(`/users/${encodeURIComponent(username)}/wants/${id}`, token, 0, "PUT");
export const removeFromDiscogsWantlist = (token, username, id) => dg(`/users/${encodeURIComponent(username)}/wants/${id}`, token, 0, "DELETE");
