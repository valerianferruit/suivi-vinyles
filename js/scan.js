// Scan de code-barres (caméra) + recherche Discogs / MusicBrainz.
import { searchByBarcode, releaseDetails } from "./discogs.js";
import { mbByBarcode } from "./lookup.js";

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let ctx, stream, stopLoop = null, results = [], busy = false, session = 0;

const ZXING_URL = "https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js";
function loadZXing() {
  if (globalThis.ZXing) return Promise.resolve(globalThis.ZXing);
  return new Promise((ok, ko) => {
    const s = document.createElement("script");
    s.src = ZXING_URL; s.onload = () => ok(globalThis.ZXing); s.onerror = ko;
    document.head.appendChild(s);
  });
}

export function isValidEan(code) {
  const d = String(code).replace(/\D/g, "");
  if (![8, 12, 13].includes(d.length)) return false;
  const digits = d.padStart(13, "0").split("").map(Number);
  const check = digits.pop();
  const sum = digits.reduce((acc, n, i) => acc + n * (i % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

function status(msg) { $("scan-status").textContent = msg; }

async function startCamera() {
  const my = ++session;
  const isStale = () => my !== session || !$("dlg-scan").open;
  const view = $("scan-view");
  view.innerHTML = "";
  if (!navigator.mediaDevices?.getUserMedia) {
    view.hidden = true;
    status("Caméra indisponible sur cet appareil : tape le code-barres ci-dessous.");
    return;
  }
  view.hidden = false;
  const video = document.createElement("video");
  video.setAttribute("playsinline", ""); video.muted = true;
  view.appendChild(video);
  let local;
  try {
    local = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } }, audio: false });
  } catch {
    if (isStale()) return;
    view.hidden = true;
    status("Accès à la caméra refusé. Autorise-le dans ton navigateur, ou tape le code ci-dessous.");
    return;
  }
  if (isStale()) { local.getTracks().forEach(t => t.stop()); return; }
  stream = local;
  video.srcObject = stream;
  await video.play().catch(() => {});
  status("Vise le code-barres au dos de la pochette.");

  let detect;
  if ("BarcodeDetector" in globalThis) {
    const bd = new BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e"] });
    detect = async () => (await bd.detect(video))[0]?.rawValue;
  } else {
    const ZX = await loadZXing();
    const hints = new Map([[ZX.DecodeHintType.POSSIBLE_FORMATS, [ZX.BarcodeFormat.EAN_13, ZX.BarcodeFormat.EAN_8, ZX.BarcodeFormat.UPC_A, ZX.BarcodeFormat.UPC_E]]]);
    const reader = new ZX.MultiFormatReader();
    reader.setHints(hints);
    const canvas = document.createElement("canvas");
    const g = canvas.getContext("2d", { willReadFrequently: true });
    detect = async () => {
      if (!video.videoWidth) return null;
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      g.drawImage(video, 0, 0);
      try {
        const bitmap = new ZX.BinaryBitmap(new ZX.HybridBinarizer(new ZX.HTMLCanvasElementLuminanceSource(canvas)));
        return reader.decode(bitmap).getText();
      } catch { return null; } finally { reader.reset(); }
    };
  }
  if (isStale()) { local.getTracks().forEach(t => t.stop()); return; }
  let alive = true;
  stopLoop = () => { alive = false; };
  const loop = async () => {
    if (!alive || isStale()) return;
    if (!busy) {
      const code = await detect().catch(() => null);
      if (code && isValidEan(code)) {
        navigator.vibrate?.(80);
        $("f-manual-barcode").value = code;
        await lookup(code);
      }
    }
    setTimeout(loop, 250);
  };
  loop();
}

function stopCamera() {
  session++;
  stopLoop?.(); stopLoop = null;
  stream?.getTracks().forEach(t => t.stop()); stream = null;
}

async function lookup(code) {
  busy = true;
  const box = $("scan-results");
  const token = ctx.store.getSetting("discogsToken");
  status(`Code ${code} : recherche…`);
  box.innerHTML = "";
  try {
    results = [];
    if (token) {
      try { results = await searchByBarcode(code, token); } catch (e) { status(e.message); }
    }
    if (!results.length) results = await mbByBarcode(code).catch(() => []);
  } catch { results = []; }
  const dup = ctx.store.findDuplicate({ barcode: code }) ||
    results.map(r => ctx.store.findDuplicate({ artist: r.artist, title: r.title })).find(Boolean);
  const warn = dup ? `<div class="warn">Tu as déjà « ${esc(dup.title)} » dans ta ${dup.list === "collection" ? "collection" : "wishlist"}.</div>` : "";
  if (!results.length) {
    status(`Aucun album trouvé pour ${code}.`);
    box.innerHTML = warn + `<button class="btn ghost wide" data-manual>Ajouter à la main avec ce code</button>`;
    setTimeout(() => { busy = false; }, 2500); // on peut rescanner
    return;
  }
  status(`${results.length} résultat(s) pour ${code}${token ? "" : " (ajoute ton jeton Discogs dans Réglages pour la couleur et le prix)"}`);
  box.innerHTML = warn + results.map((r, i) => `
    <div class="result">
      ${r.cover ? `<img src="${esc(r.cover)}" alt="" data-ph="">` : `<div class="ph"></div>`}
      <div class="info"><b>${esc(r.title)}</b><small>${esc(r.artist)}${r.year ? " · " + esc(r.year) : ""}</small><small>${esc(r.format || r.label || "")}</small></div>
      <div class="acts">
        <button class="btn primary" data-i="${i}" data-to="wishlist">Wishlist</button>
        <button class="btn ghost" data-i="${i}" data-to="collection">Collection</button>
        <button class="btn ghost" data-i="${i}" data-to="edit">Modifier</button>
      </div>
    </div>`).join("");
  // La détection reste en pause tant que l'utilisateur n'a pas choisi.
}

async function enrich(r) {
  const token = ctx.store.getSetting("discogsToken");
  let d = {};
  if (r.source === "discogs" && token) {
    try { d = await releaseDetails(r.discogsId, token); } catch (e) { ctx.toast(e.message); }
  }
  return {
    artist: d.artist || r.artist, title: d.title || r.title, year: d.year || r.year, label: d.label || r.label,
    genre: d.genre || r.genre, color: d.color || "", limited: !!d.limited, price: d.price ?? null,
    priceKind: d.priceKind || "", rarity: d.rarity ?? null, barcode: r.barcode || d.barcode || "",
    cover: d.coverLarge || r.coverLarge || r.cover || "", mbid: r.mbid || "", discogsId: r.discogsId || null,
    discogsUrl: d.url || "", edition: d.edition || "", have: d.have ?? r.have ?? null, want: d.want ?? r.want ?? null,
    numForSale: d.numForSale ?? null,
  };
}

export function openScan(c) {
  ctx = c;
  const dlg = $("dlg-scan");
  $("scan-results").innerHTML = "";
  $("f-manual-barcode").value = "";
  busy = false;
  dlg.showModal();
  startCamera();
  if (!dlg.dataset.bound) {
    dlg.dataset.bound = "1";
    dlg.addEventListener("close", stopCamera);
    $("form-barcode").addEventListener("submit", async e => {
      e.preventDefault();
      const code = $("f-manual-barcode").value.replace(/\D/g, "");
      if (code.length < 8) { ctx.toast("Code-barres trop court"); return; }
      await lookup(code);
    });
    $("scan-results").addEventListener("click", async e => {
      if (e.target.closest("[data-manual]")) {
        const code = $("f-manual-barcode").value.replace(/\D/g, "");
        dlg.close(); ctx.openEdit(null, { barcode: code, list: "wishlist" });
        return;
      }
      const b = e.target.closest("[data-i]");
      if (!b) return;
      const r = results[+b.dataset.i];
      b.disabled = true; const label = b.textContent; b.textContent = "…";
      const data = await enrich(r);
      b.disabled = false; b.textContent = label;
      if (b.dataset.to === "edit") {
        dlg.close();
        const { discogsId, discogsUrl, edition, have, want, numForSale, priceKind } = data;
        ctx.openEdit(null, { ...data, list: ctx.state.list }, { discogsId, discogsUrl, edition, have, want, numForSale, priceKind });
        return;
      }
      await ctx.store.add({ ...data, list: b.dataset.to });
      ctx.toast(b.dataset.to === "collection" ? `« ${data.title} » ajouté à ta collection` : `« ${data.title} » ajouté à ta wishlist`);
      $("scan-results").innerHTML = "";
      $("f-manual-barcode").value = "";
      status("Ajouté ! Tu peux scanner le suivant.");
      busy = false;
    });
  }
}
