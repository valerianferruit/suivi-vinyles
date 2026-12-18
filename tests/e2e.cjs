// Tests de bout en bout (Playwright + Chrome).
// Usage : node tests/e2e.cjs [nombre_de_passes]   (serveur local lancé automatiquement)
// MusicBrainz est interrogé pour de vrai ; Discogs est simulé (il exige un jeton personnel).
const { chromium } = require("playwright");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const FX = path.join(__dirname, "fixtures");
const PORT = 8765;
const BASE = `http://localhost:${PORT}/`;
const PASSES = +process.argv[2] || 3;

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
function serve() {
  return http.createServer((req, res) => {
    const p = path.join(ROOT, decodeURIComponent(new URL(req.url, BASE).pathname).replace(/\/$/, "/index.html"));
    if (!p.startsWith(ROOT) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream" });
    fs.createReadStream(p).pipe(res);
  }).listen(PORT);
}

const results = [];
async function test(name, fn, page) {
  const t0 = Date.now();
  try { await fn(page); results.push({ name, ok: true, ms: Date.now() - t0 }); console.log(`  ✓ ${name}`); }
  catch (e) {
    results.push({ name, ok: false, err: e.message }); console.log(`  ✗ ${name}\n    ${e.message.split("\n")[0]}`);
    await page.evaluate(() => document.querySelectorAll("dialog[open]").forEach(d => d.close())).catch(() => {});
  }
}
function assert(c, msg) { if (!c) throw new Error(msg); }

async function setup(browser, { offline = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["camera"] });
  const page = await ctx.newPage();
  page.on("pageerror", e => console.log("    [pageerror]", e.message));
  const cover = fs.readFileSync(path.join(FX, "cover.png"));
  await page.route("https://coverartarchive.org/**", r => offline ? r.abort() : r.fulfill({ body: cover, contentType: "image/png" }));
  await page.route("https://i.discogs.com/**", r => r.fulfill({ body: cover, contentType: "image/png" }));
  await page.route("https://api.discogs.com/**", r => {
    const u = new URL(r.request().url());
    if (u.searchParams.get("token") !== "test-token") return r.fulfill({ status: 401, body: '{"message":"You must authenticate"}' });
    if (u.pathname === "/database/search") return r.fulfill({ path: path.join(FX, "discogs-search.json") });
    if (u.pathname.startsWith("/releases/")) return r.fulfill({ path: path.join(FX, "discogs-release.json") });
    if (u.pathname.startsWith("/marketplace/stats/")) return r.fulfill({ path: path.join(FX, "discogs-stats.json") });
    return r.fulfill({ status: 404, body: "{}" });
  });
  if (offline) await page.route("https://musicbrainz.org/**", r => r.abort());
  await page.goto(BASE);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector("#grid", { state: "attached" });
  await page.waitForFunction(() => window.__sv);
  return { ctx, page };
}

const ALBUMS = [
  { artist: "Miles Davis", title: "Kind of Blue", genre: "Jazz", year: "1959" },
  { artist: "Dolly Parton", title: "Jolene", genre: "Country", year: "1974" },
  { artist: "American Football", title: "American Football", genre: "Emo", year: "1999" },
];

async function manualAdd(page, a, list = "collection") {
  await page.click("#btn-add");
  await page.check(`#form-edit input[name=list][value=${list}]`, { force: true });
  await page.fill("#f-artist", a.artist);
  await page.fill("#f-title", a.title);
  await page.click("#btn-find-cover");
  await page.waitForSelector("#cover-results .cover-opt[data-i]", { timeout: 20000 });
  // Choisit le premier candidat dont le titre correspond
  const idx = await page.$$eval("#cover-results .cover-opt[data-i]", (els, [t, y]) => {
    const ok = e => e.title.toLowerCase().endsWith(t.toLowerCase());
    let i = els.findIndex(e => ok(e) && e.textContent.includes(y));
    if (i < 0) i = els.findIndex(ok);
    return els[Math.max(0, i)].dataset.i;
  }, [a.title, a.year]);
  await page.click(`#cover-results .cover-opt[data-i="${idx}"]`);
  if (a.genre) await page.fill("#f-genre", a.genre);
  await page.click("#btn-save");
  await page.waitForSelector("#dlg-edit:not([open])", { state: "attached" });
}

async function run(browser, pass) {
  console.log(`\nPasse ${pass}/${PASSES}`);
  let { ctx, page } = await setup(browser);
  const T = (n, f) => test(`[${pass}] ${n}`, f, page);
  test.timeout = 45000;

  await T("Liste vide affiche un message", async p => {
    assert(await p.isVisible("#empty"), "message vide absent");
    assert((await p.textContent("#empty")).includes("collection est vide"), "texte inattendu");
  });

  await T("Ajout manuel + choix de pochette (3 albums réels via MusicBrainz)", async p => {
    for (const a of ALBUMS) await manualAdd(p, a);
    const recs = await p.evaluate(() => window.__sv.store.all());
    assert(recs.length === 3, `3 vinyles attendus, ${recs.length} trouvés`);
    for (const a of ALBUMS) {
      const r = recs.find(x => x.title.toLowerCase() === a.title.toLowerCase());
      assert(r, `${a.title} absent`);
      assert(/^https:\/\/coverartarchive\.org\/release-group\/[0-9a-f-]+\/front-500$/.test(r.cover), `pochette invalide pour ${a.title}: ${r.cover}`);
      assert(r.year === a.year, `année ${a.title}: ${r.year} au lieu de ${a.year}`);
      assert(r.list === "collection", "mauvaise liste");
    }
    assert((await p.$$("#grid .card")).length === 3, "grille incomplète");
    assert((await p.textContent("#count-collection")) === "3", "compteur faux");
  });

  await T("Pochette : le choix « Sans pochette » est respecté", async p => {
    await p.click("#btn-add");
    await p.fill("#f-artist", "Daft Punk"); await p.fill("#f-title", "Discovery");
    await p.click("#btn-find-cover");
    await p.waitForSelector("#cover-results .cover-opt[data-none]", { timeout: 20000 });
    await p.click("#cover-results .cover-opt[data-i]");
    await p.click("#cover-results .cover-opt[data-none]");
    await p.click("#btn-save");
    const r = await p.evaluate(() => window.__sv.store.all().find(x => x.title === "Discovery"));
    assert(r && r.cover === "", "la pochette aurait dû être vide");
    assert(await p.isVisible(`#grid .card[data-id="${r.id}"] .cover.ph`), "placeholder absent");
  });

  await T("Doublon détecté avant ajout", async p => {
    await p.click("#btn-add");
    await p.fill("#f-artist", "miles davis"); await p.fill("#f-title", "Kind Of Blue");
    await p.click("#btn-save");
    await p.waitForTimeout(200);
    assert(await p.evaluate(() => document.getElementById("dlg-edit").open), "le formulaire aurait dû rester ouvert");
    assert((await p.textContent("#toast")).includes("Déjà dans ta collection"), "pas d'alerte doublon");
    await p.click("#dlg-edit [data-close]");
  });

  await T("Wishlist : ajout puis « Je l'ai acheté »", async p => {
    await p.click('.tab[data-list="wishlist"]');
    await p.click("#btn-add");
    assert(await p.isChecked('#form-edit input[value="wishlist"]'), "la liste par défaut devrait être wishlist");
    await p.fill("#f-artist", "Taylor Swift"); await p.fill("#f-title", "Folklore"); await p.fill("#f-genre", "Pop");
    await p.fill("#f-color", "Beige"); await p.check("#f-limited");
    await p.click("#btn-save");
    assert((await p.textContent("#count-wishlist")) === "1", "wishlist devrait contenir 1");
    await p.click("#grid .card");
    await p.click('#dlg-detail [data-act="move"]');
    assert((await p.textContent("#count-wishlist")) === "0", "wishlist devrait être vide");
    assert((await p.textContent("#count-collection")) === "5", "collection devrait contenir 5");
    const r = await p.evaluate(() => window.__sv.store.all().find(x => x.title === "Folklore"));
    assert(r.list === "collection" && r.acquiredAt && r.limited && r.color === "Beige", "déplacement incorrect");
  });

  await T("Recherche type Spotify (insensible aux accents/majuscules)", async p => {
    await p.click('.tab[data-list="collection"]');
    await p.fill("#q", "DOLLY");
    assert((await p.$$("#grid .card")).length === 1, "1 résultat attendu pour DOLLY");
    await p.fill("#q", "jolene");
    assert((await p.$$("#grid .card")).length === 1, "1 résultat attendu pour jolene");
    await p.fill("#q", "zzzz");
    assert((await p.textContent("#empty")).includes("Aucun résultat"), "message aucun résultat absent");
    await p.fill("#q", "");
    assert((await p.$$("#grid .card")).length === 5, "5 vinyles attendus");
  });

  await T("Tri par genre (puces)", async p => {
    const chips = await p.$$eval("#genres .chip", els => els.map(e => e.textContent));
    for (const g of ["Tous", "Jazz", "Country", "Emo", "Pop"]) assert(chips.includes(g), `puce ${g} absente (${chips})`);
    for (const [g, n] of [["Jazz", 1], ["Emo", 1], ["Country", 1]]) {
      await p.click(`#genres .chip[data-genre="${g}"]`);
      assert((await p.$$("#grid .card")).length === n, `${n} vinyle(s) ${g} attendu(s)`);
    }
    await p.click('#genres .chip[data-genre=""]');
    assert((await p.$$("#grid .card")).length === 5, "retour à Tous");
  });

  await T("Page artiste depuis la fiche", async p => {
    const id = await p.evaluate(() => window.__sv.store.all().find(x => x.artist === "Miles Davis").id);
    await p.click(`#grid .card[data-id="${id}"]`);
    await p.click("#dlg-detail .artist-link");
    assert(await p.isVisible("#artist-header"), "en-tête artiste absent");
    assert((await p.textContent("#artist-header h2")) === "Miles Davis", "mauvais artiste");
    assert((await p.$$("#grid .card")).length === 1, "1 album attendu");
    await p.click("#btn-clear-artist");
    assert((await p.$$("#grid .card")).length === 5, "retour à la liste complète");
  });

  await T("Modification d'un vinyle", async p => {
    const id = await p.evaluate(() => window.__sv.store.all().find(x => x.title === "Jolene").id);
    await p.click(`#grid .card[data-id="${id}"]`);
    await p.click('#dlg-detail [data-act="edit"]');
    assert((await p.inputValue("#f-title")) === "Jolene", "formulaire non prérempli");
    await p.fill("#f-rarity", "4"); await p.fill("#f-price", "32,5"); await p.fill("#f-notes", "Pressage US");
    await p.click("#btn-save");
    const r = await p.evaluate(id => window.__sv.store.get(id), id);
    assert(r.rarity === 4 && r.price === 32.5 && r.notes === "Pressage US", `valeurs: ${JSON.stringify([r.rarity, r.price, r.notes])}`);
    assert(r.cover.includes("coverartarchive"), "la pochette doit être conservée");
    await p.click(`#grid .card[data-id="${id}"]`);
    const txt = await p.textContent("#dlg-detail");
    assert(txt.includes("★★★★☆") && txt.includes("32,50"), "fiche non mise à jour");
    await p.click("#dlg-detail [data-close]");
  });

  await T("Validation : année invalide refusée", async p => {
    await p.click("#btn-add");
    await p.fill("#f-artist", "X"); await p.fill("#f-title", "Y"); await p.fill("#f-year", "99");
    await p.evaluate(() => document.getElementById("form-edit").requestSubmit());
    await p.waitForTimeout(150);
    assert(await p.evaluate(() => document.getElementById("dlg-edit").open), "formulaire fermé à tort");
    await p.click("#dlg-edit [data-close]");
    assert(!(await p.evaluate(() => window.__sv.store.all().some(r => r.title === "Y"))), "vinyle invalide enregistré");
  });

  await T("Suppression avec confirmation", async p => {
    const id = await p.evaluate(() => window.__sv.store.all().find(x => x.title === "Discovery").id);
    await p.click(`#grid .card[data-id="${id}"]`);
    await p.click('#dlg-detail [data-act="delete"]');
    assert(await p.evaluate(id => !!window.__sv.store.get(id), id), "supprimé sans confirmation");
    await p.click('#dlg-detail [data-act="delete"]');
    assert(await p.evaluate(id => !window.__sv.store.get(id), id), "non supprimé après confirmation");
  });

  await T("Données conservées après rechargement", async p => {
    await p.reload(); await p.waitForSelector("#grid .card");
    assert((await p.$$("#grid .card")).length === 4, "4 vinyles attendus après rechargement");
  });

  await T("Export puis import JSON", async p => {
    await p.click("#btn-settings");
    const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#btn-export")]);
    const file = await dl.path();
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    assert(data.length === 4, "export incomplet");
    await p.evaluate(() => { localStorage.clear(); });
    await p.reload();
    await p.click("#btn-settings");
    await p.setInputFiles("#f-import", file);
    await p.waitForFunction(() => window.__sv.store.all().length === 4);
    await p.click("#dlg-settings [data-close]");
  });

  await T("Version affichée dans Réglages", async p => {
    await p.click("#btn-settings");
    const v = await p.textContent("#app-version");
    const src = fs.readFileSync(path.join(ROOT, "js/version.js"), "utf8").match(/"([\d.]+)"/)[1];
    assert(v === "v" + src, `version affichée « ${v} » au lieu de v${src}`);
    assert(fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8").includes(`## ${src}`), "version absente du CHANGELOG");
    await p.click("#dlg-settings [data-close]");
  });

  await T("Tri : année, artiste, prix, ajouts récents (choix mémorisé)", async p => {
    await p.evaluate(async () => {
      const s = window.__sv.store;
      const id = n => s.all().find(r => r.title === n).id;
      await s.update(id("Kind of Blue"), { price: 30 });
      await s.update(id("Folklore"), { price: 45, year: "2020" });
    });
    const titles = () => p.$$eval("#grid .card .t", els => els.map(e => e.textContent));
    const pick = async k => { await p.click("#btn-sort"); assert(await p.isVisible("#sort-menu"), "menu de tri fermé"); await p.click(`#sort-menu [data-sort="${k}"]`); assert(!(await p.isVisible("#sort-menu")), "menu resté ouvert"); };
    await pick("year-asc");
    assert(JSON.stringify(await titles()) === JSON.stringify(["Kind of Blue", "Jolene", "American Football", "Folklore"]), `année ↑ : ${await titles()}`);
    await pick("year-desc");
    assert(JSON.stringify(await titles()) === JSON.stringify(["Folklore", "American Football", "Jolene", "Kind of Blue"]), `année ↓ : ${await titles()}`);
    await pick("price-desc");
    const t = await titles();
    assert(t[0] === "Folklore" && t[1] === "Jolene" && t[2] === "Kind of Blue" && t[3] === "American Football", `prix : ${t}`);
    await pick("artist");
    assert(JSON.stringify(await titles()) === JSON.stringify(["American Football", "Jolene", "Kind of Blue", "Folklore"]), `artiste : ${await titles()}`);
    await pick("year-desc");
    await p.reload(); await p.waitForSelector("#grid .card");
    assert((await titles())[0] === "Folklore", "le tri choisi n'est pas mémorisé");
    await pick("artist");
  });

  await T("Pochette perso : import depuis la galerie", async p => {
    await p.click("#btn-add");
    await p.fill("#f-artist", "Groupe Local"); await p.fill("#f-title", "Démo introuvable");
    await p.setInputFiles("#f-cover-file", path.join(FX, "cover.png"));
    await p.waitForSelector('#cover-results img[alt="Pochette importée"]');
    await p.click("#btn-save");
    const r = await p.evaluate(() => window.__sv.store.all().find(x => x.title === "Démo introuvable"));
    assert(r && r.cover.startsWith("data:image/jpeg;base64,"), "pochette non enregistrée");
    assert(r.cover.length < 120000, `image trop lourde (${r.cover.length})`);
    const dims = await p.evaluate(src => new Promise(ok => { const i = new Image(); i.onload = () => ok([i.width, i.height]); i.src = src; }), r.cover);
    assert(dims[0] === dims[1] && dims[0] <= 500, `dimensions ${dims}`);
    assert(await p.isVisible(`#grid .card[data-id="${r.id}"] img.cover`), "pochette non affichée dans la grille");
  });

  await T("Pochette perso : appareil photo et glisser-déposer", async p => {
    assert(await p.getAttribute("#f-cover-camera", "capture") === "environment", "le bouton photo n'ouvre pas la caméra");
    const id = await p.evaluate(() => window.__sv.store.all().find(x => x.title === "Démo introuvable").id);
    await p.click(`#grid .card[data-id="${id}"]`);
    await p.click('#dlg-detail [data-act="edit"]');
    // Glisser-déposer d'une image (PNG 300x200 rouge, recadrée en carré)
    await p.evaluate(async () => {
      const c = document.createElement("canvas"); c.width = 300; c.height = 200;
      const g = c.getContext("2d"); g.fillStyle = "#c00"; g.fillRect(0, 0, 300, 200);
      const blob = await new Promise(ok => c.toBlob(ok, "image/png"));
      const dt = new DataTransfer(); dt.items.add(new File([blob], "photo.png", { type: "image/png" }));
      const zone = document.getElementById("dlg-edit");
      zone.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
      zone.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await p.waitForSelector('#cover-results img[alt="Pochette importée"]');
    await p.click("#btn-save");
    const r = await p.evaluate(id => window.__sv.store.get(id), id);
    const info = await p.evaluate(src => new Promise(ok => { const i = new Image(); i.onload = () => { const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const g = c.getContext("2d"); g.drawImage(i, 0, 0); ok([i.width, i.height, ...g.getImageData(5, 5, 1, 1).data.slice(0, 3)]); }; i.src = src; }), r.cover);
    assert(info[0] === 200 && info[1] === 200, `recadrage carré attendu, ${info[0]}x${info[1]}`);
    assert(info[2] > 150 && info[3] < 60, `couleur inattendue ${info.slice(2)}`);
    // Un fichier qui n'est pas une image est refusé
    await p.click("#btn-add");
    await p.setInputFiles("#f-cover-file", { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
    await p.waitForFunction(() => document.getElementById("toast").textContent.includes("pas une image"));
    await p.click("#dlg-edit [data-close]");
    await p.evaluate(id => window.__sv.store.remove(id), id);
  });

  await T("Scan : code tapé, sans jeton Discogs (MusicBrainz réel)", async p => {
    await p.click("#btn-scan");
    await p.fill("#f-manual-barcode", "888751119215");
    await p.click("#form-barcode button");
    await p.waitForSelector("#scan-results .result", { timeout: 20000 });
    const t = await p.textContent("#scan-results");
    assert(/Kind of Blue/i.test(t), "Kind of Blue non trouvé");
    assert(t.includes("Tu as déjà"), "alerte « déjà possédé » absente");
    await p.click("#dlg-scan [data-close]");
  });

  await T("Scan : réglage du jeton Discogs + enrichissement (couleur, limitée, prix, rareté)", async p => {
    await p.click("#btn-settings");
    await p.fill("#f-discogs", "test-token");
    await p.click('#form-settings button[type="submit"]');
    await p.click('.tab[data-list="wishlist"]');
    await p.click("#btn-scan");
    await p.fill("#f-manual-barcode", "888751119215");
    await p.click("#form-barcode button");
    await p.waitForSelector('#scan-results [data-to="wishlist"]', { timeout: 10000 });
    await p.click('#scan-results [data-i="0"][data-to="wishlist"]');
    await p.waitForFunction(() => window.__sv.store.all().some(r => r.discogsId === 7654321));
    const r = await p.evaluate(() => window.__sv.store.all().find(r => r.discogsId === 7654321));
    assert(r.list === "wishlist", "devrait être en wishlist");
    assert(r.color === "Bleu translucide", `couleur: ${r.color}`);
    assert(r.limited === true, "édition limitée non détectée");
    assert(r.price === 24.5, `prix: ${r.price}`);
    assert(r.rarity === 5, `rareté: ${r.rarity}`);
    assert(r.label === "Columbia" && r.genre === "Jazz" && r.year === "2015", `infos: ${r.label} ${r.genre} ${r.year}`);
    await p.click("#dlg-scan [data-close]");
    assert((await p.textContent("#count-wishlist")) === "1", "compteur wishlist");
  });

  await T("Scan : jeton Discogs invalide → message clair + repli MusicBrainz", async p => {
    await p.evaluate(() => window.__sv.store.setSettings({ discogsToken: "mauvais" }));
    await p.click("#btn-scan");
    await p.fill("#f-manual-barcode", "888751119215");
    await p.click("#form-barcode button");
    await p.waitForSelector("#scan-results .result", { timeout: 20000 });
    assert(/Kind of Blue/i.test(await p.textContent("#scan-results")), "repli MusicBrainz absent");
    await p.click("#dlg-scan [data-close]");
    await p.evaluate(() => window.__sv.store.setSettings({ discogsToken: "test-token" }));
  });

  await T("Scan : bouton Modifier ouvre le formulaire prérempli", async p => {
    await p.click("#btn-scan");
    await p.fill("#f-manual-barcode", "888751119215");
    await p.click("#form-barcode button");
    await p.waitForSelector('#scan-results [data-to="edit"]');
    await p.click('#scan-results [data-i="0"][data-to="edit"]');
    await p.waitForSelector("#dlg-edit[open]");
    assert((await p.inputValue("#f-color")) === "Bleu translucide", "couleur non préremplie");
    assert((await p.inputValue("#f-price")) === "24.5", "prix non prérempli");
    await p.click("#dlg-edit [data-close]");
  });

  await T("Scan par caméra (vidéo simulée d'un code-barres)", async p => {
    await p.click("#btn-scan");
    await p.waitForFunction(() => document.getElementById("f-manual-barcode").value === "888751119215", null, { timeout: 15000 });
    await p.waitForSelector("#scan-results .result", { timeout: 15000 });
    await p.click("#dlg-scan [data-close]");
    await p.waitForTimeout(300); // l'événement « close » est asynchrone
    const live = await p.evaluate(() => [...document.querySelectorAll("#scan-view video")].some(v => v.srcObject?.active));
    assert(!live, "la caméra devrait être coupée à la fermeture");
  });

  await ctx.close();

  ({ ctx, page } = await setup(browser, { offline: true }));
  await test(`[${pass}] Recherche de pochette hors connexion : message et ajout sans pochette`, async p => {
    await p.click("#btn-add");
    await p.fill("#f-artist", "Miles Davis"); await p.fill("#f-title", "Kind of Blue");
    await p.click("#btn-find-cover");
    await p.waitForSelector("text=Recherche impossible", { timeout: 10000 });
    await p.click("#btn-save");
    assert((await p.$$("#grid .card")).length === 1, "ajout sans pochette impossible");
  }, page);
  await test(`[${pass}] Pochette injoignable : initiale affichée à la place`, async p => {
    await p.evaluate(() => window.__sv.store.add({ artist: "Nirvana", title: "Nevermind", list: "collection", cover: "https://coverartarchive.org/release-group/x/front-500" }));
    await p.waitForFunction(() => [...document.querySelectorAll("#grid .cover.ph")].some(e => e.textContent === "N"));
  }, page);
  await ctx.close();
}

(async () => {
  const server = serve();
  const y4m = path.join(FX, "barcode.y4m");
  if (!fs.existsSync(y4m)) require("child_process").execSync(`ffmpeg -loglevel error -y -loop 1 -i "${path.join(FX, "barcode.png")}" -t 3 -pix_fmt yuv420p -r 10 "${y4m}"`);
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || "/usr/bin/google-chrome",
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${y4m}`],
  });
  for (let i = 1; i <= PASSES; i++) await run(browser, i);
  await browser.close(); server.close();
  const ko = results.filter(r => !r.ok);
  console.log(`\n${results.length - ko.length}/${results.length} tests réussis sur ${PASSES} passe(s).`);
  fs.writeFileSync(path.join(__dirname, "last-run.json"), JSON.stringify(results, null, 1));
  process.exit(ko.length ? 1 : 0);
})();
