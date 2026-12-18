import { Store } from "./store.js";
import { searchAlbums, GENRES } from "./lookup.js";
import { VERSION } from "./version.js";
import { CONDITIONS, CONDITION_LABELS, fetchDiscogsAccount, setMinGap, discogsIdentity, discogsAccountIds, addToDiscogsCollection, addToDiscogsWantlist, removeFromDiscogsWantlist } from "./discogs.js";
import { refreshPrices, autoCheckAlerts, linkToDiscogs } from "./prices.js";
import { renderStats } from "./stats.js";

const store = new Store(window.SV_CONFIG || {});
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const state = {
  list: "collection",
  query: "",
  genre: "",
  artist: "",      // filtre "page artiste"
  editingId: null,
  chosenCover: null,
  sort: (() => { try { return localStorage.getItem("sv.sort") || "artist"; } catch { return "artist"; } })(),
};
window.__sv = { store, state }; // utile pour les tests

/* ---------- Utilitaires UI ---------- */
let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

function openSheet(dlg) { if (!dlg.open) dlg.showModal(); }
function closeSheet(dlg) { if (dlg.open) dlg.close(); }
document.addEventListener("click", e => {
  const c = e.target.closest("[data-close]");
  if (c) closeSheet(c.closest("dialog"));
});
// Fermer en touchant le fond
document.querySelectorAll("dialog.sheet").forEach(d => d.addEventListener("click", e => { if (e.target === d) closeSheet(d); }));

function initials(s) { return esc((s || "?").trim().charAt(0).toUpperCase()); }
function coverImg(rec, cls = "cover") {
  if (rec.cover) return `<img class="${cls}" src="${esc(rec.cover)}" alt="" loading="lazy" data-ph="${initials(rec.title)}">`;
  return `<div class="${cls} ph">${initials(rec.title)}</div>`;
}
// Pochette introuvable : on affiche l'initiale à la place.
document.addEventListener("error", e => {
  const img = e.target;
  if (img.tagName !== "IMG") return;
  if (img.dataset.ph !== undefined) {
    const d = document.createElement("div");
    d.className = img.className + " ph";
    d.textContent = img.dataset.ph;
    img.replaceWith(d);
  } else if (img.closest(".cover-opt[data-i]")) {
    img.closest(".cover-opt").remove();
  }
}, true);
const stars = n => n ? "★".repeat(n) + "☆".repeat(5 - n) : "—";
const euro = n => (n || n === 0) && n !== "" ? Number(n).toLocaleString("fr-FR", { style: "currency", currency: "EUR" }) : "—";

/* ---------- Liste ---------- */
function filtered() {
  const q = norm(state.query);
  return store.all()
    .filter(r => r.list === state.list)
    .filter(r => !state.genre || r.genre === state.genre)
    .filter(r => !state.artist || norm(r.artist) === norm(state.artist))
    .filter(r => !q || norm(`${r.artist} ${r.title} ${r.label || ""} ${r.year || ""}`).includes(q))
    .sort(SORTS[state.sort] || SORTS.artist);
}

// Tris disponibles ; les vinyles sans année ou sans prix vont toujours à la fin.
const byArtist = (a, b) => norm(a.artist).localeCompare(norm(b.artist)) || String(a.year || "").localeCompare(String(b.year || "")) || norm(a.title).localeCompare(norm(b.title));
const missingLast = (va, vb, dir) => (va == null || va === "") - (vb == null || vb === "") || (va == null || va === "" ? 0 : dir * (va - vb));
const num = v => (v == null || v === "" || isNaN(+v)) ? null : +v;
const SORTS = {
  "artist": byArtist,
  "year-asc": (a, b) => missingLast(num(a.year), num(b.year), 1) || byArtist(a, b),
  "year-desc": (a, b) => missingLast(num(a.year), num(b.year), -1) || byArtist(a, b),
  "price-desc": (a, b) => missingLast(num(a.price), num(b.price), -1) || byArtist(a, b),
  "added": (a, b) => (b.addedAt || 0) - (a.addedAt || 0),
};

function renderSortMenu() {
  document.querySelectorAll("#sort-menu [data-sort]").forEach(b => b.setAttribute("aria-checked", String(b.dataset.sort === state.sort)));
  $("btn-sort").classList.toggle("on", state.sort !== "artist");
}
function toggleSortMenu(open) {
  const m = $("sort-menu");
  const show = open ?? m.hidden;
  m.hidden = !show;
  $("btn-sort").setAttribute("aria-expanded", String(show));
}
$("btn-sort").addEventListener("click", e => { e.stopPropagation(); renderSortMenu(); toggleSortMenu(); });
$("sort-menu").addEventListener("click", e => {
  const b = e.target.closest("[data-sort]");
  if (!b) return;
  state.sort = b.dataset.sort;
  try { localStorage.setItem("sv.sort", state.sort); } catch {}
  toggleSortMenu(false);
  render();
});
document.addEventListener("click", e => { if (!e.target.closest(".sort-wrap")) toggleSortMenu(false); });
document.addEventListener("keydown", e => { if (e.key === "Escape") toggleSortMenu(false); });

function renderCounts() {
  const all = store.all();
  $("count-collection").textContent = all.filter(r => r.list === "collection").length;
  $("count-wishlist").textContent = all.filter(r => r.list === "wishlist").length;
}

function renderGenres() {
  const used = [...new Set(store.all().filter(r => r.list === state.list).map(r => r.genre).filter(Boolean))].sort((a, b) => a.localeCompare(b, "fr"));
  if (state.genre && !used.includes(state.genre)) state.genre = "";
  $("genres").innerHTML = used.length
    ? [`<button class="chip ${state.genre ? "" : "active"}" data-genre="">Tous</button>`,
       ...used.map(g => `<button class="chip ${state.genre === g ? "active" : ""}" data-genre="${esc(g)}">${esc(g)}</button>`)].join("")
    : "";
  $("genre-list").innerHTML = [...new Set([...GENRES, ...used])].map(g => `<option value="${esc(g)}">`).join("");
}

function renderArtistHeader(items) {
  const h = $("artist-header");
  if (!state.artist) { h.hidden = true; return; }
  const all = store.all().filter(r => norm(r.artist) === norm(state.artist));
  const withCover = all.find(r => r.cover);
  const col = all.filter(r => r.list === "collection").length;
  const wish = all.filter(r => r.list === "wishlist").length;
  h.innerHTML = `
    <div class="av">${withCover ? `<img src="${esc(withCover.cover)}" alt="">` : initials(state.artist)}</div>
    <div style="flex:1">
      <h2>${esc(all[0]?.artist || state.artist)}</h2>
      <p>${col} dans la collection · ${wish} en wishlist</p>
    </div>
    <button class="btn ghost" id="btn-clear-artist">Tout voir</button>`;
  h.hidden = false;
}

function render() {
  renderCounts();
  renderSortMenu();
  renderGenres();
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t.dataset.list === state.list));
  const items = filtered();
  renderArtistHeader(items);
  $("grid").innerHTML = items.map(r => `
    <button class="card" data-id="${esc(r.id)}">
      ${coverImg(r)}
      <div class="t">${esc(r.title)}</div>
      <div class="a">${esc(r.artist)}${r.year ? " · " + esc(r.year) : ""}</div>
      ${r.deal ? `<span class="badge deal">Dispo à ${euro(r.deal.price)}</span>` : r.limited ? `<span class="badge">${esc(r.color || "Édition limitée")}</span>` : ""}
    </button>`).join("");
  renderAlerts();
  const empty = $("empty");
  if (items.length) { empty.hidden = true; return; }
  empty.hidden = false;
  const hasAny = store.all().some(r => r.list === state.list);
  empty.innerHTML = hasAny
    ? `<strong>Aucun résultat</strong>Essaie un autre mot ou un autre genre.`
    : state.list === "collection"
      ? `<strong>Ta collection est vide</strong>Ajoute ton premier vinyle avec le bouton « Ajouter ».`
      : `<strong>Ta wishlist est vide</strong>Scanne un vinyle en boutique ou ajoute-le à la main.`;
}

function renderAlerts() {
  const el = $("alerts");
  const deals = store.all().filter(r => r.list === "wishlist" && r.deal);
  if (state.list !== "wishlist" || !deals.length || state.artist) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `<b>${deals.length === 1 ? "1 disque de ta wishlist est" : `${deals.length} disques de ta wishlist sont`} sous ton prix</b>` +
    deals.map(r => `<button data-id="${esc(r.id)}">${esc(r.artist)} · ${esc(r.title)} : ${euro(r.deal.price)} (ton max ${euro(r.maxPrice)})</button>`).join("");
}
$("alerts").addEventListener("click", e => { const b = e.target.closest("[data-id]"); if (b) showDetail(b.dataset.id); });

store.onChange(render);

document.querySelector(".tabs").addEventListener("click", e => {
  const t = e.target.closest(".tab");
  if (!t) return;
  state.list = t.dataset.list;
  state.genre = "";
  render();
});
$("genres").addEventListener("click", e => {
  const c = e.target.closest(".chip");
  if (!c) return;
  state.genre = c.dataset.genre;
  render();
});
$("q").addEventListener("input", e => { state.query = e.target.value; render(); });
$("artist-header").addEventListener("click", e => {
  if (e.target.id === "btn-clear-artist") { state.artist = ""; render(); }
});
$("grid").addEventListener("click", e => {
  const c = e.target.closest(".card");
  if (c) showDetail(c.dataset.id);
});

/* ---------- Fiche détail ---------- */
function listenLinks(r) {
  const q = encodeURIComponent(`${r.artist} ${r.title}`);
  return [["Spotify", `https://open.spotify.com/search/${q}`], ["Apple Music", `https://music.apple.com/fr/search?term=${q}`], ["Deezer", `https://www.deezer.com/search/${q}`]]
    .map(([n, u]) => `<a href="${u}" target="_blank" rel="noopener">Écouter sur ${n}</a>`).join("");
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
function showDetail(id) {
  const r = store.get(id);
  if (!r) return;
  const other = r.list === "collection" ? "wishlist" : "collection";
  const dlg = $("dlg-detail");
  dlg.innerHTML = `
    <div class="inner detail">
      <div class="sheet-head"><span class="muted">${r.list === "collection" ? "Collection" : "Wishlist"}</span>
        <button type="button" class="icon-btn" data-close aria-label="Fermer">✕</button></div>
      ${coverImg(r, "detail-cover")}
      <h2>${esc(r.title)}</h2>
      <button class="artist-link" data-artist="${esc(r.artist)}">${esc(r.artist)}</button>
      <div class="facts">
        <div class="fact"><span>Année</span><b>${esc(r.year || "—")}</b></div>
        <div class="fact"><span>Genre</span><b>${esc(r.genre || "—")}</b></div>
        <div class="fact"><span>Vinyle</span><b>${esc(r.color || "Noir")}${r.limited ? " · limitée" : ""}</b></div>
        <div class="fact"><span>Label</span><b>${esc(r.label || "—")}</b></div>
        ${r.rarity ? `<div class="fact"><span>Rareté</span><b class="stars" aria-label="${r.rarity} sur 5">${stars(r.rarity)}</b></div>` : ""}
        <div class="fact"><span>Prix Discogs${r.priceKind ? " " + esc(r.priceKind) : ""}</span><b>${euro(r.price)}</b></div>
        ${r.list === "collection" ? `<div class="fact"><span>Prix payé</span><b>${euro(r.paid)}</b></div>` : `<div class="fact"><span>Alerte sous</span><b>${euro(r.maxPrice)}</b></div>`}
        ${r.media || r.sleeve ? `<div class="fact"><span>État disque / pochette</span><b>${esc(r.media || "—")} / ${esc(r.sleeve || "—")}</b></div>` : ""}
        ${r.boughtAt || r.shop ? `<div class="fact"><span>Acheté</span><b>${esc([r.boughtAt ? new Date(r.boughtAt + "T12:00").toLocaleDateString("fr-FR") : "", r.shop].filter(Boolean).join(" · "))}</b></div>` : ""}
      </div>
      ${r.deal ? `<p class="warn">En vente à ${euro(r.deal.price)} sur Discogs, sous ton prix de ${euro(r.maxPrice)}.</p>` : ""}
      <div class="listen">${listenLinks(r)}</div>
      ${r.have != null ? `<p class="muted">Sur Discogs : ${esc(r.have)} personnes l'ont, ${esc(r.want ?? 0)} le veulent${r.numForSale != null ? `, ${esc(r.numForSale)} en vente` : ""}.</p>` : ""}
      ${r.edition ? `<p class="muted">Édition : ${esc(r.edition)}</p>` : ""}
      ${r.discogsUrl && /^https:\/\/www\.discogs\.com\//.test(r.discogsUrl) ? `<p><a href="${esc(r.discogsUrl)}" target="_blank" rel="noopener">Voir sur Discogs</a></p>` : ""}
      ${r.notes ? `<p class="notes">${esc(r.notes)}</p>` : ""}
      <div class="detail-actions">
        ${r.list === "wishlist" ? `<button class="btn primary" data-act="move">Je l'ai acheté</button>` : `<button class="btn ghost" data-act="move">Mettre en wishlist</button>`}
        <button class="btn ghost" data-act="edit">Modifier</button>
        <button class="btn danger" data-act="delete">Supprimer</button>
      </div>
    </div>`;
  dlg.onclick = async e => {
    if (e.target === dlg) return closeSheet(dlg);
    const a = e.target.closest("[data-act]");
    const art = e.target.closest("[data-artist]");
    if (art) { closeSheet(dlg); openArtist(art.dataset.artist); return; }
    if (!a) return;
    if (a.dataset.act === "move") {
      await store.update(r.id, { list: other, deal: null, ...(other === "collection" ? { acquiredAt: Date.now(), boughtAt: r.boughtAt || today() } : {}) });
      closeSheet(dlg);
      if (other === "collection") { toast("Ajouté à ta collection : note le prix payé"); openEdit(r.id); setTimeout(() => { const a = document.activeElement; if (!a || !a.matches("input, textarea, select") || a === $("f-paid")) $("f-paid").focus(); }, 80); }
      else toast("Déplacé dans la wishlist");
    } else if (a.dataset.act === "edit") {
      closeSheet(dlg); openEdit(r.id);
    } else if (a.dataset.act === "delete") {
      if (a.dataset.confirm) {
        await store.remove(r.id); closeSheet(dlg); toast("Vinyle supprimé");
      } else {
        a.dataset.confirm = "1"; a.textContent = "Confirmer la suppression";
      }
    }
  };
  openSheet(dlg);
}

function openArtist(name) {
  state.artist = name;
  state.query = "";
  $("q").value = "";
  const all = store.all().filter(r => norm(r.artist) === norm(name));
  if (!all.some(r => r.list === state.list) && all.length) state.list = all[0].list;
  render();
  scrollTo({ top: 0 });
}

/* ---------- Ajout / modification ---------- */
const form = $("form-edit");
const FIELDS = ["artist", "title", "year", "genre", "color", "label", "barcode", "rarity", "price", "notes", "media", "sleeve", "paid", "boughtAt", "shop", "maxPrice"];
const condOptions = `<option value="">Non précisé</option>` + CONDITIONS.map(([k]) => `<option value="${k}">${CONDITION_LABELS[k]}</option>`).join("");
$("f-media").innerHTML = condOptions;
$("f-sleeve").innerHTML = condOptions;
const syncListAttr = () => { form.dataset.list = form.list.value; };
form.addEventListener("change", e => { if (e.target.name === "list") syncListAttr(); });
const money = v => { if (v == null || String(v).trim() === "") return null; const n = parseFloat(String(v).replace(/\s/g, "").replace(",", ".")); return isNaN(n) || n < 0 ? NaN : Math.round(n * 100) / 100; };

export function openEdit(id = null, prefill = {}, extra = null) {
  state.editingId = id;
  state.prefillExtra = extra;
  const r = id ? store.get(id) : { list: state.list, ...prefill };
  form.reset();
  FIELDS.forEach(f => { $("f-" + f).value = r[f] ?? ""; });
  $("f-limited").checked = !!r.limited;
  form.list.value = r.list || state.list;
  syncListAttr();
  $("shop-list").innerHTML = [...new Set(store.all().map(x => x.shop).filter(Boolean))].map(x => `<option value="${esc(x)}">`).join("");
  state.chosenCover = r.cover ? { cover: r.cover, mbid: r.mbid || "" } : null;
  $("edit-title").textContent = id ? "Modifier le vinyle" : "Ajouter un vinyle";
  $("btn-save").textContent = id ? "Enregistrer" : "Ajouter";
  const box = $("cover-results");
  if (state.chosenCover) {
    box.hidden = false;
    box.innerHTML = `<p class="cover-note">${id ? "Pochette actuelle" : "Pochette trouvée"}</p>
      <button type="button" class="cover-opt sel" data-cur><img src="${esc(r.cover)}" alt=""><small>Actuelle</small></button>`;
  } else { box.hidden = true; box.innerHTML = ""; }
  openSheet($("dlg-edit"));
  // Place le curseur sur « Artiste », sauf si l'utilisateur a déjà commencé à saisir ailleurs.
  if (!id && !prefill.artist) setTimeout(() => { if (!$("dlg-edit").contains(document.activeElement) || document.activeElement === $("dlg-edit") || document.activeElement.matches("[data-close], .icon-btn")) $("f-artist").focus(); }, 50);
}
window.__sv.openEdit = openEdit;

let lastCandidates = [];
$("btn-find-cover").addEventListener("click", async () => {
  const artist = $("f-artist").value.trim();
  const title = $("f-title").value.trim();
  if (!artist && !title) { toast("Renseigne l'artiste et l'album"); return; }
  const box = $("cover-results");
  const btn = $("btn-find-cover");
  btn.disabled = true; btn.textContent = "Recherche…";
  box.hidden = false; box.innerHTML = `<p class="cover-note">Recherche en cours…</p>`;
  try {
    lastCandidates = await searchAlbums(artist, title);
    if (!lastCandidates.length) {
      box.innerHTML = `<p class="cover-note">Aucun album trouvé. Vérifie l'orthographe, ou ajoute-le sans pochette.</p>`;
    } else {
      box.innerHTML = `<p class="cover-note">Touche la bonne pochette pour la choisir :</p>` +
        lastCandidates.map((c, i) => `
          <button type="button" class="cover-opt" data-i="${i}" title="${esc(c.artist)} · ${esc(c.title)}">
            <img src="${esc(c.cover)}" alt="${esc(c.title)}" loading="lazy">
            <small>${esc(c.title)}${c.year ? " · " + esc(c.year) : ""}</small>
          </button>`).join("") +
        `<button type="button" class="cover-opt" data-none><div class="ph">Sans pochette</div><small>Aucune</small></button>`;
    }
  } catch (err) {
    console.error(err);
    box.innerHTML = `<p class="cover-note">Recherche impossible pour le moment (connexion ?). Tu peux ajouter le vinyle sans pochette.</p>`;
  } finally {
    btn.disabled = false; btn.textContent = "Chercher la pochette";
  }
});

/* Pochette personnelle : photo, galerie ou glisser-déposer */
// Réduit l'image (500 px max, JPEG) pour qu'elle reste légère à stocker et synchroniser.
async function imageToDataUrl(file, max = 500, quality = 0.78) {
  if (!file || !/^image\//.test(file.type)) throw new Error("Ce fichier n'est pas une image");
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch {
    src = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ko(new Error("Image illisible")); i.src = URL.createObjectURL(file); });
  }
  const w = src.width, h = src.height;
  // Recadrage carré centré, comme une pochette
  const side = Math.min(w, h), size = Math.min(max, side);
  const c = document.createElement("canvas");
  c.width = c.height = size;
  c.getContext("2d").drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
  return c.toDataURL("image/jpeg", quality);
}

async function useOwnCover(file) {
  try {
    const url = await imageToDataUrl(file);
    state.chosenCover = { cover: url, mbid: "", own: true };
    const box = $("cover-results");
    box.hidden = false;
    box.innerHTML = `<p class="cover-note">Ta pochette :</p>
      <button type="button" class="cover-opt sel" data-cur><img src="${url}" alt="Pochette importée"><small>Ma photo</small></button>
      <button type="button" class="cover-opt" data-none><div class="ph">Sans pochette</div><small>Aucune</small></button>`;
    toast("Pochette ajoutée");
  } catch (err) {
    toast(err.message || "Image illisible");
  }
}
for (const id of ["f-cover-camera", "f-cover-file"]) {
  $(id).addEventListener("change", e => { const f = e.target.files[0]; if (f) useOwnCover(f); e.target.value = ""; });
}
{
  const zone = $("dlg-edit");
  const cz = $("cover-zone");
  const hasFile = e => [...(e.dataTransfer?.types || [])].includes("Files");
  zone.addEventListener("dragover", e => { if (!hasFile(e)) return; e.preventDefault(); cz.classList.add("drag"); });
  zone.addEventListener("dragleave", e => { if (e.target === zone || !zone.contains(e.relatedTarget)) cz.classList.remove("drag"); });
  zone.addEventListener("drop", e => {
    if (!hasFile(e)) return;
    e.preventDefault(); cz.classList.remove("drag");
    const f = [...e.dataTransfer.files].find(f => f.type.startsWith("image/"));
    if (f) useOwnCover(f); else toast("Dépose une image (JPEG, PNG…)");
  });
}

$("cover-results").addEventListener("click", e => {
  const o = e.target.closest(".cover-opt");
  if (!o) return;
  document.querySelectorAll("#cover-results .cover-opt").forEach(x => x.classList.toggle("sel", x === o));
  if (o.dataset.none !== undefined) { state.chosenCover = null; return; }
  if (o.dataset.cur !== undefined) return;
  const c = lastCandidates[+o.dataset.i];
  state.chosenCover = { cover: c.coverLarge, mbid: c.mbid };
  // Complète les champs vides avec les infos trouvées
  if (!$("f-year").value && c.year) $("f-year").value = c.year;
  if (!$("f-genre").value && c.genre) $("f-genre").value = c.genre;
  if (c.artist && !$("f-artist").value) $("f-artist").value = c.artist;
});

form.addEventListener("submit", async e => {
  e.preventDefault();
  const data = {};
  FIELDS.forEach(f => { data[f] = $("f-" + f).value.trim(); });
  if (!data.artist || !data.title) { toast("L'artiste et l'album sont obligatoires"); return; }
  if (data.year && !/^\d{4}$/.test(data.year)) { toast("L'année doit avoir 4 chiffres"); return; }
  data.rarity = data.rarity ? Math.min(5, Math.max(1, parseInt(data.rarity, 10))) : null;
  for (const k of ["price", "paid", "maxPrice"]) {
    data[k] = money(data[k]);
    if (Number.isNaN(data[k])) { toast("Montant invalide"); $("f-" + k).focus(); return; }
  }
  if (data.boughtAt && !/^\d{4}-\d{2}-\d{2}$/.test(data.boughtAt)) data.boughtAt = "";
  const before = state.editingId ? store.get(state.editingId) : null;
  if (data.rarity != null && data.rarity !== (before?.rarity ?? null)) data.rarityManual = true;
  if (data.rarity == null) data.rarityManual = false;
  data.limited = $("f-limited").checked;
  data.list = form.list.value;
  data.cover = state.chosenCover?.cover || "";
  if (data.cover.startsWith("data:")) data.cover = await store.uploadCover(data.cover);
  if (data.list === "collection") data.maxPrice = null;
  if (data.list === "wishlist") data.deal = before?.maxPrice === data.maxPrice ? (before?.deal ?? null) : null;
  data.mbid = state.chosenCover?.mbid || "";
  const dup = store.findDuplicate(data, state.editingId);
  if (dup && !form.dataset.dupOk) {
    form.dataset.dupOk = "1";
    toast(`Déjà dans ta ${dup.list === "collection" ? "collection" : "wishlist"}. Appuie encore pour ajouter quand même.`);
    return;
  }
  delete form.dataset.dupOk;
  if (state.editingId) {
    await store.update(state.editingId, data);
    toast("Modifications enregistrées");
  } else {
    await store.add({ ...(state.prefillExtra || {}), ...data });
    toast(data.list === "collection" ? "Ajouté à ta collection" : "Ajouté à ta wishlist");
  }
  state.prefillExtra = null;
  state.list = data.list;
  closeSheet($("dlg-edit"));
  render();
});
$("dlg-edit").addEventListener("close", () => { delete form.dataset.dupOk; });

$("btn-add").addEventListener("click", () => openEdit());

/* ---------- Scan (étape 2) ---------- */
$("btn-scan").addEventListener("click", async () => {
  try {
    const mod = await import("./scan.js");
    mod.openScan({ store, openEdit, toast, state, render });
  } catch (err) {
    console.error(err);
    toast("Le scan arrive bientôt");
  }
});

/* ---------- Réglages ---------- */
function renderSettings() {
  const status = $("sync-status");
  const box = $("auth-box");
  if (!store.syncEnabled) {
    status.textContent = "Synchro non configurée : tes vinyles sont enregistrés sur cet appareil uniquement.";
    box.innerHTML = "";
  } else if (store.signedIn) {
    status.textContent = `Connecté : ${store.user.email}. Tes vinyles sont synchronisés.`;
    box.innerHTML = `<button type="button" class="btn ghost" id="btn-logout">Se déconnecter</button>`;
  } else {
    status.textContent = "Connecte-toi avec ton e-mail pour retrouver tes vinyles sur tous tes appareils. Tu recevras un lien de connexion.";
    box.innerHTML = `<div class="row"><label class="field"><span>E-mail</span><input id="f-email" type="email" autocomplete="email"></label>
      <button type="button" class="btn primary" id="btn-login">Recevoir le lien</button></div>`;
  }
  $("f-discogs").value = store.getSetting("discogsToken") || "";
  $("app-version").textContent = "v" + VERSION;
  renderShareBox();
}

/* ---------- Import Discogs ---------- */
$("btn-discogs-import").addEventListener("click", async () => {
  const token = $("f-discogs").value.trim() || store.getSetting("discogsToken");
  if (!token) { toast("Colle d'abord ton jeton Discogs"); return; }
  const btn = $("btn-discogs-import"), st = $("import-status");
  btn.disabled = true;
  try {
    await store.setSettings({ discogsToken: token });
    st.textContent = "Connexion à Discogs…";
    const acc = await fetchDiscogsAccount(token, msg => { st.textContent = msg; });
    const known = new Set(store.all().map(r => r.discogsId).filter(Boolean));
    const fresh = [...acc.collection, ...acc.wishlist].filter(r => !known.has(r.discogsId) && !store.findDuplicate({ artist: r.artist, title: r.title }));
    const n = await store.importMany(fresh);
    st.textContent = `${n} vinyle(s) importé(s) depuis le compte ${acc.username} (${acc.collection.length} en collection, ${acc.wishlist.length} en wantlist, doublons ignorés). Les prix s'actualisent depuis l'écran Stats.`;
  } catch (e) {
    st.textContent = "Import impossible : " + e.message;
  } finally { btn.disabled = false; }
});

/* ---------- Envoi vers Discogs (aperçu puis confirmation) ---------- */
let pushPlan = null;
$("btn-discogs-push").addEventListener("click", async () => {
  const token = $("f-discogs").value.trim() || store.getSetting("discogsToken");
  const box = $("push-box"), btn = $("btn-discogs-push");
  if (!token) { toast("Colle d'abord ton jeton Discogs"); return; }
  btn.disabled = true; pushPlan = null;
  const st = msg => { box.innerHTML = `<p class="muted">${esc(msg)}</p>`; };
  try {
    await store.setSettings({ discogsToken: token });
    st("Connexion à Discogs…");
    const username = await discogsIdentity(token);
    const ids = await discogsAccountIds(token, username, st);
    const mine = store.all();
    const unlinked = mine.filter(r => !r.discogsId);
    let i = 0;
    for (const r of unlinked) {
      st(`Recherche des pressages sur Discogs : ${++i}/${unlinked.length}`);
      const id = await linkToDiscogs(r, token).catch(() => null);
      if (id) await store.update(r.id, { discogsId: id, discogsUrl: `https://www.discogs.com/release/${id}` });
    }
    const all = store.all();
    const uniq = arr => { const seen = new Set(); return arr.filter(r => !seen.has(r.discogsId) && seen.add(r.discogsId)); };
    const localCol = new Set(all.filter(r => r.list === "collection" && r.discogsId).map(r => r.discogsId));
    pushPlan = {
      token, username,
      toCollection: uniq(all.filter(r => r.list === "collection" && r.discogsId && !ids.collection.has(r.discogsId))),
      toWants: uniq(all.filter(r => r.list === "wishlist" && r.discogsId && !ids.wants.has(r.discogsId) && !ids.collection.has(r.discogsId) && !localCol.has(r.discogsId))),
      fromWants: uniq(all.filter(r => r.list === "collection" && r.discogsId && ids.wants.has(r.discogsId))),
      notFound: all.filter(r => !r.discogsId),
    };
    const p = pushPlan, li = arr => arr.slice(0, 8).map(r => `<li>${esc(r.artist)} · ${esc(r.title)}</li>`).join("") + (arr.length > 8 ? `<li>… et ${arr.length - 8} autre(s)</li>` : "");
    const nothing = !p.toCollection.length && !p.toWants.length && !p.fromWants.length;
    box.innerHTML = `<div class="push-plan">
      <p><b>Compte Discogs : ${esc(username)}</b></p>
      ${p.toCollection.length ? `<p>${p.toCollection.length} à ajouter à ta collection Discogs :</p><ul>${li(p.toCollection)}</ul>` : ""}
      ${p.toWants.length ? `<p>${p.toWants.length} à ajouter à ta wantlist :</p><ul>${li(p.toWants)}</ul>` : ""}
      ${p.fromWants.length ? `<label class="field check"><input type="checkbox" id="f-push-unwant" checked><span>Retirer de ta wantlist les ${p.fromWants.length} disque(s) que tu as achetés</span></label>` : ""}
      ${p.notFound.length ? `<p class="muted">${p.notFound.length} vinyle(s) introuvable(s) sur Discogs, ignoré(s) : ${p.notFound.slice(0, 5).map(r => esc(r.title)).join(", ")}${p.notFound.length > 5 ? "…" : ""}</p>` : ""}
      ${nothing ? `<p>Ton Discogs est déjà à jour.</p>` : `<div class="row"><button type="button" class="btn ghost" id="btn-push-cancel">Annuler</button><button type="button" class="btn primary" id="btn-push-go">Envoyer vers Discogs</button></div>`}
    </div>`;
  } catch (e) {
    st("Envoi impossible : " + e.message);
  } finally { btn.disabled = false; }
});
$("push-box").addEventListener("click", async e => {
  if (e.target.id === "btn-push-cancel") { pushPlan = null; $("push-box").innerHTML = ""; return; }
  if (e.target.id !== "btn-push-go" || !pushPlan) return;
  const p = pushPlan, box = $("push-box");
  const unwant = $("f-push-unwant")?.checked ? p.fromWants : [];
  pushPlan = null;
  const total = p.toCollection.length + p.toWants.length + unwant.length;
  let done = 0, failed = 0;
  const step = () => { box.innerHTML = `<p class="muted">Envoi vers Discogs : ${done}/${total}</p>`; };
  step();
  for (const [list, fn] of [[p.toCollection, addToDiscogsCollection], [p.toWants, addToDiscogsWantlist], [unwant, removeFromDiscogsWantlist]]) {
    for (const r of list) {
      try { await fn(p.token, p.username, r.discogsId); } catch (err) { failed++; console.warn(r.title, err); if (/invalide/.test(err.message)) break; }
      done++; step();
    }
  }
  box.innerHTML = `<p>${total - failed} modification(s) envoyée(s) à ton compte Discogs${failed ? `, ${failed} en échec (réessaie plus tard)` : ""}.</p>`;
});

/* ---------- Partage de la wishlist ---------- */
const shareUrl = t => `${location.origin}${location.pathname}?share=${t}`;
async function renderShareBox() {
  const box = $("share-box");
  if (!store.syncEnabled || !store.signedIn) { box.innerHTML = `<p class="muted">Connecte-toi (Synchronisation) pour créer un lien de partage.</p>`; return; }
  box.innerHTML = `<p class="muted">Chargement…</p>`;
  let t = null;
  try { t = await store.getShareToken(false); } catch {}
  box.innerHTML = t
    ? `<p class="muted">Tes proches voient ta wishlist avec ce lien, sans pouvoir la modifier ni voir tes notes.</p>
       <div class="share-link"><input id="share-url" readonly value="${esc(shareUrl(t))}"><button type="button" class="btn ghost" id="btn-share-copy">Copier</button></div>
       <button type="button" class="btn danger" id="btn-share-revoke">Désactiver le lien</button>`
    : `<p class="muted">Crée un lien pour montrer ta wishlist (pratique pour les cadeaux).</p>
       <button type="button" class="btn ghost" id="btn-share-create">Créer un lien de partage</button>`;
}
$("share-box").addEventListener("click", async e => {
  try {
    if (e.target.id === "btn-share-create") { await store.getShareToken(true); await renderShareBox(); toast("Lien créé"); }
    if (e.target.id === "btn-share-revoke") { await store.revokeShare(); await renderShareBox(); toast("Lien désactivé"); }
    if (e.target.id === "btn-share-copy") {
      const url = $("share-url").value;
      try { await navigator.clipboard.writeText(url); toast("Lien copié"); }
      catch { $("share-url").select(); toast("Sélectionné : copie-le"); }
    }
  } catch (err) { toast("Partage indisponible : " + (err.message || err)); }
});

async function showSharedView(token) {
  document.body.classList.add("sharing");
  const el = $("shared-view");
  el.hidden = false;
  el.innerHTML = `<p class="muted">Chargement de la wishlist…</p>`;
  try {
    const items = await store.fetchShared(token);
    el.innerHTML = `<h1>Wishlist vinyles</h1><p class="muted">${items.length} disque(s) recherché(s). Lecture seule.</p>
      <div class="grid" style="margin-top:18px">${items.map(r => `
        <div class="card">${coverImg(r)}<div class="t">${esc(r.title)}</div><div class="a">${esc(r.artist)}${r.year ? " · " + esc(r.year) : ""}</div>
        ${r.color && r.color !== "Noir" ? `<span class="badge">${esc(r.color)}</span>` : ""}</div>`).join("")}</div>`;
  } catch {
    el.innerHTML = `<h1>Lien invalide</h1><p class="muted">Ce lien de partage n'existe pas ou a été désactivé.</p>`;
  }
}

/* ---------- Stats et prix ---------- */
$("btn-stats").addEventListener("click", () => { renderStats($("stats-body"), store.all()); $("refresh-status").textContent = ""; openSheet($("dlg-stats")); });
$("btn-refresh-prices").addEventListener("click", async () => {
  const token = store.getSetting("discogsToken");
  const st = $("refresh-status"), btn = $("btn-refresh-prices");
  if (!token) { st.textContent = "Ajoute ton jeton Discogs dans Réglages pour actualiser les prix."; return; }
  btn.disabled = true;
  try {
    const res = await refreshPrices(store, { token, onProgress: (i, n, r) => { st.textContent = `Actualisation ${i}/${n} : ${r.title}`; } });
    st.textContent = `${res.updated} prix actualisé(s) sur ${res.total}.${res.deals ? ` ${res.deals} alerte(s) de prix dans ta wishlist.` : ""}`;
    renderStats($("stats-body"), store.all());
  } catch (e) { st.textContent = e.message; }
  finally { btn.disabled = false; }
});
$("btn-settings").addEventListener("click", () => { renderSettings(); openSheet($("dlg-settings")); });
$("auth-box").addEventListener("click", async e => {
  if (e.target.id === "btn-login") {
    const email = $("f-email").value.trim();
    if (!/^\S+@\S+\.\S+$/.test(email)) { toast("E-mail invalide"); return; }
    try { await store.signIn(email); toast("Lien envoyé, regarde tes e-mails"); }
    catch (err) { toast("Erreur : " + err.message); }
  }
  if (e.target.id === "btn-logout") { await store.signOut(); renderSettings(); }
});
$("form-settings").addEventListener("submit", async e => {
  e.preventDefault();
  await store.setSettings({ discogsToken: $("f-discogs").value.trim() });
  closeSheet($("dlg-settings"));
  toast("Réglages enregistrés");
});
$("btn-export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(store.all(), null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `vinyles-${new Date().toLocaleDateString("fr-CA")}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$("f-import").addEventListener("change", async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const list = JSON.parse(await file.text());
    if (!Array.isArray(list)) throw new Error("format");
    const n = await store.importMany(list);
    toast(`${n} vinyle(s) importé(s)`);
  } catch { toast("Fichier invalide"); }
  e.target.value = "";
});

addEventListener("sv-storage-full", () => toast(store.signedIn ? "Mémoire du navigateur pleine : tes vinyles restent sauvegardés en ligne" : "Mémoire du navigateur pleine : active la synchro dans Réglages"));

/* ---------- File d'attente des scans hors connexion ---------- */
async function flushScanQueue() {
  if (!navigator.onLine) return;
  const mod = await import("./scan.js");
  const res = await mod.processQueue({ store });
  if (res.added) toast(`${res.added} vinyle(s) scanné(s) hors connexion ajouté(s)`);
}
addEventListener("online", () => flushScanQueue().catch(() => {}));
window.__sv.flushScanQueue = flushScanQueue;
window.__sv.setMinGap = setMinGap;

/* ---------- Démarrage ---------- */
const shareToken = new URLSearchParams(location.search).get("share");
if (shareToken) {
  showSharedView(shareToken);
} else {
  render();
  store.init().then(() => {
    render();
    flushScanQueue().catch(() => {});
    autoCheckAlerts(store, res => { if (res.deals) toast(`${res.deals} disque(s) de ta wishlist sous ton prix`); }).catch(() => {});
  }).catch(err => console.warn(err));
}
if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
