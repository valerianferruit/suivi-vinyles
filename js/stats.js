// Écran Stats : valeur, dépenses, genres, décennies, disques remarquables.
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const euro = n => Number(n).toLocaleString("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: n >= 1000 ? 0 : 2 });
const num = v => (v == null || v === "" || isNaN(+v)) ? null : +v;

export function computeStats(records) {
  const col = records.filter(r => r.list === "collection");
  const wish = records.filter(r => r.list === "wishlist");
  const priced = col.filter(r => num(r.price) != null);
  const paid = col.filter(r => num(r.paid) != null);
  const both = col.filter(r => num(r.price) != null && num(r.paid) != null);
  const count = (arr, key) => {
    const m = new Map();
    arr.forEach(r => { const k = key(r); if (k) m.set(k, (m.get(k) || 0) + 1); });
    return [...m.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), "fr"));
  };
  return {
    count: col.length,
    value: priced.reduce((s, r) => s + num(r.price), 0),
    pricedCount: priced.length,
    paid: paid.reduce((s, r) => s + num(r.paid), 0),
    paidCount: paid.length,
    gain: both.reduce((s, r) => s + num(r.price) - num(r.paid), 0),
    gainCount: both.length,
    wishCount: wish.length,
    wishCost: wish.filter(r => num(r.price) != null).reduce((s, r) => s + num(r.price), 0),
    deals: wish.filter(r => r.deal).length,
    limited: col.filter(r => r.limited).length,
    genres: count(col, r => r.genre),
    decades: count(col, r => /^\d{4}$/.test(r.year || "") ? `${r.year.slice(0, 3)}0s` : "").sort((a, b) => a[0].localeCompare(b[0])),
    valuable: [...priced].sort((a, b) => num(b.price) - num(a.price)).slice(0, 5),
    rarest: col.filter(r => r.rarity).sort((a, b) => b.rarity - a.rarity || (a.have ?? 1e9) - (b.have ?? 1e9)).slice(0, 5),
  };
}

function bars(rows) {
  const max = Math.max(1, ...rows.map(r => r[1]));
  return `<div class="bars">${rows.map(([k, n]) => `<div class="bar"><span>${esc(k)}</span><i style="width:${Math.round(n / max * 100)}%"></i><em>${n}</em></div>`).join("")}</div>`;
}

export function renderStats(el, records) {
  const s = computeStats(records);
  if (!s.count && !s.wishCount) { el.innerHTML = `<p class="muted">Ajoute des vinyles pour voir tes statistiques.</p>`; return s; }
  const gainCls = s.gain > 0 ? "up" : s.gain < 0 ? "down" : "";
  el.innerHTML = `
    <div class="kpis">
      <div class="kpi"><span>Vinyles</span><b id="st-count">${s.count}</b></div>
      <div class="kpi"><span>Valeur estimée${s.pricedCount < s.count ? ` (${s.pricedCount} avec prix)` : ""}</span><b id="st-value">${euro(s.value)}</b></div>
      <div class="kpi"><span>Dépensé${s.paidCount < s.count ? ` (${s.paidCount} renseignés)` : ""}</span><b id="st-paid">${euro(s.paid)}</b></div>
      <div class="kpi"><span>Plus-value${s.gainCount ? ` (${s.gainCount} disques)` : ""}</span><b id="st-gain" class="${gainCls}">${s.gainCount ? (s.gain > 0 ? "+" : "") + euro(s.gain) : "—"}</b></div>
      <div class="kpi"><span>Wishlist</span><b>${s.wishCount}</b></div>
      <div class="kpi"><span>Coût de la wishlist</span><b>${euro(s.wishCost)}</b></div>
    </div>
    ${s.genres.length ? `<h3>Par genre</h3>${bars(s.genres)}` : ""}
    ${s.decades.length ? `<h3>Par décennie</h3>${bars(s.decades)}` : ""}
    ${s.valuable.length ? `<h3>Les plus chers</h3><ul class="top-list">${s.valuable.map(r => `<li><span>${esc(r.artist)} · ${esc(r.title)}</span><span>${euro(num(r.price))}</span></li>`).join("")}</ul>` : ""}
    ${s.rarest.length ? `<h3>Les plus rares</h3><ul class="top-list">${s.rarest.map(r => `<li><span>${esc(r.artist)} · ${esc(r.title)}</span><span class="stars">${"★".repeat(r.rarity)}</span></li>`).join("")}</ul>` : ""}
    ${s.limited ? `<p class="muted">${s.limited} édition(s) limitée(s) dans ta collection.</p>` : ""}`;
  return s;
}
