// Actualisation des prix Discogs et alertes de prix sur la wishlist.
import { releaseDetails, searchByBarcode, searchByText } from "./discogs.js";

const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");

// Retrouve le pressage Discogs d'un vinyle ajouté à la main (code-barres d'abord, sinon artiste + album).
export async function linkToDiscogs(r, token) {
  let res = [];
  if (r.barcode) res = await searchByBarcode(r.barcode, token).catch(() => []);
  if (!res.length) res = await searchByText(r.artist, r.title, token).catch(() => []);
  const ok = res.find(x => norm(x.title) === norm(r.title) && (!x.artist || norm(x.artist) === norm(r.artist))) ||
             res.find(x => norm(x.title) === norm(r.title));
  return ok?.discogsId || null;
}

// Calcule l'alerte : le moins cher en vente est sous le prix choisi.
export function dealFor(r, lowest) {
  const max = r.maxPrice;
  if (r.list !== "wishlist" || max == null || max === "" || lowest == null) return null;
  return lowest <= Number(max) ? { price: lowest, at: Date.now() } : null;
}

export async function refreshPrices(store, { token, records, onProgress, link = true } = {}) {
  if (!token) throw new Error("Ajoute ton jeton Discogs dans Réglages");
  const list = records || store.all();
  let done = 0, updated = 0, deals = 0;
  for (const r of list) {
    onProgress?.(++done, list.length, r);
    try {
      let id = r.discogsId;
      if (!id && link) id = await linkToDiscogs(r, token);
      if (!id) continue;
      const d = await releaseDetails(id, token, r.media || "VG+");
      const patch = {
        discogsId: id, discogsUrl: r.discogsUrl || d.url,
        price: d.price ?? r.price ?? null, priceKind: d.priceKind || r.priceKind || "",
        have: d.have, want: d.want, numForSale: d.numForSale, lowest: d.lowest,
        priceCheckedAt: Date.now(),
      };
      if (!r.rarityManual) patch.rarity = d.rarity;
      patch.deal = dealFor({ ...r, ...patch }, d.lowest);
      if (patch.deal) deals++;
      await store.update(r.id, patch);
      updated++;
    } catch (e) {
      if (/invalide/.test(e.message)) throw e;
      console.warn("Prix non actualisé pour", r.title, e);
    }
  }
  return { updated, deals, total: list.length };
}

// Vérifie les alertes de la wishlist au plus toutes les 12 h, à l'ouverture de l'appli.
export async function autoCheckAlerts(store, onDone) {
  const token = store.getSetting("discogsToken");
  const last = +store.getSetting("alertsCheckedAt") || 0;
  if (!token || Date.now() - last < 12 * 3600e3) return;
  const watch = store.all().filter(r => r.list === "wishlist" && r.maxPrice != null && r.maxPrice !== "");
  if (!watch.length) return;
  await store.setSettings({ alertsCheckedAt: Date.now() });
  const res = await refreshPrices(store, { token, records: watch, link: true }).catch(() => null);
  if (res) onDone?.(res);
}
