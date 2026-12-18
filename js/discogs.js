// API Discogs (gratuite avec un jeton personnel) : pressages, couleurs, éditions, prix, popularité.
import { genreFromTags } from "./lookup.js";

const API = "https://api.discogs.com";

async function dg(path, token) {
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${API}${path}${token ? `${sep}token=${encodeURIComponent(token)}` : ""}`);
  if (res.status === 401) throw new Error("Jeton Discogs invalide");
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
  if (have == null) return limited ? 3 : null;
  let s = 1;
  if (have < 2000) s++;
  if (have < 500) s++;
  if (want != null && have > 0 && want / have > 1.5) s++;
  if (limited) s++;
  if (numForSale != null && numForSale < 5) s++;
  return Math.max(1, Math.min(5, s));
}

// Détail complet d'un pressage : couleur, édition limitée, prix, rareté.
export async function releaseDetails(id, token) {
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
    const vgp = ps["Very Good Plus (VG+)"] || ps["Near Mint (NM or M-)"];
    if (vgp?.value) suggested = { value: Math.round(vgp.value * 100) / 100, currency: vgp.currency };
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
    priceKind: suggested ? "suggéré (VG+)" : price ? "le moins cher en vente" : "",
    numForSale: r.num_for_sale ?? null,
    have, want,
    rarity: rarityScore({ have, want, numForSale: r.num_for_sale, limited }),
    coverLarge: img?.uri || "",
    barcode: (r.identifiers || []).find(i => i.type === "Barcode")?.value?.replace(/\D/g, "") || "",
    url: r.uri || `https://www.discogs.com/release/${r.id}`,
  };
}
