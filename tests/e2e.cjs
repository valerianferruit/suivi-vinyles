// Tests de bout en bout (Playwright + Chrome).
// Usage : node tests/e2e.cjs [nombre_de_passes]   (serveur local lancé automatiquement)
// MusicBrainz : réponses réelles enregistrées dans tests/fixtures/mb (LIVE_MB=1 pour le vrai service) ; Discogs est simulé (il exige un jeton personnel).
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
  page.discogsWrites = [];
  await page.route("https://api.discogs.com/**", r => {
    const u = new URL(r.request().url());
    if (u.searchParams.get("token") !== "test-token") return r.fulfill({ status: 401, body: '{"message":"You must authenticate"}' });
    const m = r.request().method();
    if (m !== "GET") { page.discogsWrites.push(`${m} ${u.pathname}`); return r.fulfill({ status: m === "DELETE" ? 204 : 201, contentType: "application/json", body: m === "DELETE" ? "" : '{"instance_id":1}' }); }
    if (u.pathname === "/database/search") return r.fulfill({ path: path.join(FX, "discogs-search.json") });
    if (u.pathname === "/oauth/identity") return r.fulfill({ path: path.join(FX, "discogs-identity.json") });
    if (u.pathname === "/users/testeur/collection/folders/0/releases") return r.fulfill({ path: path.join(FX, "discogs-collection.json") });
    if (u.pathname === "/users/testeur/wants") return r.fulfill({ path: path.join(FX, "discogs-wants.json") });
    if (u.pathname.startsWith("/releases/")) return r.fulfill({ path: path.join(FX, "discogs-release.json") });
    if (u.pathname.startsWith("/marketplace/stats/")) return r.fulfill({ path: path.join(FX, "discogs-stats.json") });
    return r.fulfill({ status: 404, body: "{}" });
  });
  if (offline) await page.route("https://musicbrainz.org/**", r => r.abort());
  // Réponses MusicBrainz enregistrées (tests stables et polis envers leur serveur). LIVE_MB=1 pour interroger le vrai service.
  else if (!process.env.LIVE_MB) await page.route("https://musicbrainz.org/**", r => {
    const u = new URL(r.request().url());
    const query = u.searchParams.get("query") || "";
    const slug = x => x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    let name = "";
    const bc = query.match(/barcode:(\d+)/);
    if (bc) name = `barcode-${bc[1]}`;
    else {
      const t = query.match(/releasegroup:"([^"]*)"/), a = query.match(/artist:"([^"]*)"/);
      if (t && a) name = `rg-${slug(a[1])}-${slug(t[1])}`;
    }
    const f = path.join(FX, "mb", name + ".json");
    return name && fs.existsSync(f) ? r.fulfill({ path: f, contentType: "application/json" }) : r.continue();
  });
  await page.goto(BASE);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector("#grid", { state: "attached" });
  await page.waitForFunction(() => window.__sv);
  await page.evaluate(() => window.__sv.setMinGap?.(0)); // pas d'attente entre appels Discogs simulés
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
  await page.waitForSelector("#cover-results .cover-opt[data-i]", { timeout: 45000 }); // MusicBrainz peut être lent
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

  await T("Ajout manuel + choix de pochette (3 albums, réponses MusicBrainz réelles enregistrées)", async p => {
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
    await p.waitForSelector("#dlg-edit[open]"); // v1.2 : propose de saisir le prix payé
    await p.click("#dlg-edit [data-close]");
    assert((await p.textContent("#count-wishlist")) === "0", "wishlist devrait être vide");
    assert((await p.textContent("#count-collection")) === "5", "collection devrait contenir 5");
    const r = await p.evaluate(() => window.__sv.store.all().find(x => x.title === "Folklore"));
    assert(r.list === "collection" && r.acquiredAt && r.limited && r.color === "Beige", "déplacement incorrect : " + JSON.stringify(r));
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
    await p.click(".advanced summary"); // v1.2 : sauvegarde rangée dans « Avancé »
    const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#btn-export")]);
    const file = await dl.path();
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    assert(data.length === 4, "export incomplet");
    await p.evaluate(() => { localStorage.clear(); });
    await p.reload();
    await p.click("#btn-settings");
    await p.click(".advanced summary");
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

  await T("Scan : code tapé, sans jeton Discogs (MusicBrainz)", async p => {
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


// Faux client Supabase (connecté) pour tester partage et photos sans compte réel.
async function fakeSupabase(p) {
  await p.evaluate(() => {
    const st = window.__sv.store;
    const db = { shares: [], uploads: [] };
    const q = table => {
      const b = { _t: table, _op: "select", _f: {} };
      b.select = () => b; b.eq = (k, v) => { b._f[k] = v; return b; };
      b.insert = row => { b._op = "insert"; b._row = row; return b; };
      b.delete = () => { b._op = "delete"; return b; };
      b.upsert = async () => ({ error: null });
      b.maybeSingle = async () => ({ data: table === "shares" ? (db.shares[0] || null) : null, error: null });
      b.single = async () => { if (b._op === "insert") { const row = { token: "11111111-2222-4333-8444-555555555555" }; db.shares = [row]; return { data: row, error: null }; } return { data: null }; };
      b.then = (ok, ko) => { if (b._op === "delete") db.shares = []; return Promise.resolve({ data: [], error: null }).then(ok, ko); };
      return b;
    };
    st.sb = {
      from: q,
      storage: { from: () => ({ upload: async (path, blob) => { db.uploads.push({ path, size: blob.size }); return { error: null }; }, getPublicUrl: path => ({ data: { publicUrl: "https://opsntmiflwqkxngbrbbb.supabase.co/storage/v1/object/public/covers/" + path } }) }) },
      auth: { signOut: async () => {} },
    };
    st.user = { id: "user-1", email: "test@example.test" };
    window.__fakeDb = db;
  });
}

async function runV12(browser, pass) {
  const { ctx, page } = await setup(browser);
  const T = (n, f) => test(`[${pass}] v1.2 ${n}`, f, page);

  await T("Fiche : prix payé, date, magasin, état ; champs selon la liste", async p => {
    await p.click("#btn-add");
    assert(await p.isVisible("#f-paid") && !(await p.isVisible("#f-maxPrice")), "collection : prix payé visible, alerte cachée");
    await p.check('#form-edit input[value="wishlist"]', { force: true });
    assert(!(await p.isVisible("#f-paid")) && await p.isVisible("#f-maxPrice"), "wishlist : alerte visible, prix payé caché");
    await p.check('#form-edit input[value="collection"]', { force: true });
    await p.fill("#f-artist", "Miles Davis"); await p.fill("#f-title", "Kind of Blue"); await p.fill("#f-year", "1959"); await p.fill("#f-genre", "Jazz");
    await p.fill("#f-paid", "abc");
    await p.click("#btn-save");
    assert((await p.textContent("#toast")).includes("Montant invalide"), "montant invalide accepté");
    await p.fill("#f-paid", "22,90"); await p.fill("#f-price", "30");
    await p.fill("#f-boughtAt", "2026-11-28"); await p.fill("#f-shop", "Ground Zero");
    await p.selectOption("#f-media", "VG+"); await p.selectOption("#f-sleeve", "VG");
    await p.click("#btn-save");
    const r = await p.evaluate(() => window.__sv.store.all().find(x => x.title === "Kind of Blue"));
    assert(r.paid === 22.9 && r.price === 30 && r.boughtAt === "2026-11-28" && r.shop === "Ground Zero" && r.media === "VG+" && r.sleeve === "VG", JSON.stringify(r));
    assert(r.maxPrice === null, "pas d'alerte en collection");
    await p.click(`#grid .card[data-id="${r.id}"]`);
    const t = await p.textContent("#dlg-detail");
    assert(t.includes("22,90") && t.includes("Ground Zero") && t.includes("VG+ / VG") && t.includes("28/11/2026"), "fiche incomplète");
    assert(!t.includes("Rareté"), "rareté affichée sans donnée");
    const links = await p.$$eval("#dlg-detail .listen a", as => as.map(a => a.href));
    assert(links.length === 3 && links[0].startsWith("https://open.spotify.com/search/Miles%20Davis%20Kind%20of%20Blue"), `liens d'écoute ${links}`);
    await p.click("#dlg-detail [data-close]");
  });

  await T("« Je l'ai acheté » : date du jour et saisie du prix payé", async p => {
    await p.click('.tab[data-list="wishlist"]');
    await p.click("#btn-add");
    await p.fill("#f-artist", "Mitski"); await p.fill("#f-title", "Laurel Hell"); await p.fill("#f-maxPrice", "20");
    await p.click("#btn-save");
    await p.click("#grid .card");
    await p.click('#dlg-detail [data-act="move"]');
    await p.waitForSelector("#dlg-edit[open]");
    const d = new Date(), today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    assert((await p.inputValue("#f-boughtAt")) === today, "date d'achat non remplie");
    await p.waitForFunction(() => document.activeElement?.id === "f-paid", null, { timeout: 2000 }).catch(() => { throw new Error("le prix payé n'a pas le focus"); });
    await p.fill("#f-paid", "27");
    await p.click("#btn-save");
    const r = await p.evaluate(() => window.__sv.store.all().find(x => x.title === "Laurel Hell"));
    assert(r.list === "collection" && r.paid === 27 && r.maxPrice === null, JSON.stringify(r));
  });

  await T("Stats : valeur, dépensé, plus-value, genres", async p => {
    await p.click("#btn-stats");
    assert((await p.textContent("#st-count")) === "2", "nombre de vinyles");
    assert((await p.textContent("#st-value")).includes("30,00"), `valeur ${await p.textContent("#st-value")}`);
    assert((await p.textContent("#st-paid")).includes("49,90"), `dépensé ${await p.textContent("#st-paid")}`);
    assert((await p.textContent("#st-gain")).includes("+7,10"), `plus-value ${await p.textContent("#st-gain")}`);
    assert((await p.textContent("#stats-body")).includes("Jazz"), "genres absents");
    await p.click("#dlg-stats [data-close]");
  });

  await T("Actualiser les prix + alerte de prix sur la wishlist", async p => {
    await p.evaluate(() => window.__sv.store.setSettings({ discogsToken: "test-token" }));
    await p.evaluate(async () => {
      await window.__sv.store.add({ artist: "Miles Davis", title: "Kind Of Blue (bleu)", list: "wishlist", discogsId: 7654321, maxPrice: 25 });
      await window.__sv.store.add({ artist: "Miles Davis", title: "Kind of Blue", list: "wishlist", maxPrice: 10, rarity: 2, rarityManual: true });
    });
    await p.click("#btn-stats");
    await p.click("#btn-refresh-prices");
    await p.waitForFunction(() => /prix actualisé/.test(document.getElementById("refresh-status").textContent), null, { timeout: 20000 });
    const all = await p.evaluate(() => window.__sv.store.all());
    const blue = all.find(x => x.title === "Kind Of Blue (bleu)");
    assert(blue.price === 24.5 && blue.deal?.price === 24.5 && blue.rarity === 5, `bleu ${JSON.stringify(blue)}`);
    const manual = all.find(x => x.list === "wishlist" && x.title === "Kind of Blue");
    assert(manual.discogsId === 7654321, "vinyle manuel non relié à Discogs");
    assert(manual.deal === null, "alerte à tort (24,50 > 10)");
    assert(manual.rarity === 2, "rareté saisie à la main écrasée");
    const col = all.find(x => x.list === "collection" && x.title === "Kind of Blue");
    assert(col.price === 24.5 && col.discogsId === 7654321, "collection non actualisée");
    assert((await p.textContent("#refresh-status")).includes("1 alerte"), await p.textContent("#refresh-status"));
    await p.click("#dlg-stats [data-close]");
    await p.click('.tab[data-list="wishlist"]');
    assert(await p.isVisible("#alerts"), "bandeau d'alerte absent");
    assert((await p.textContent("#alerts")).includes("1 disque de ta wishlist est sous ton prix"), await p.textContent("#alerts"));
    assert((await p.$$("#grid .badge.deal")).length === 1, "badge « Dispo à » absent");
  });

  await T("Import de la collection et de la wantlist Discogs (doublons ignorés)", async p => {
    await p.click("#btn-settings");
    await p.click("#btn-discogs-import");
    await p.waitForFunction(() => /importé/.test(document.getElementById("import-status").textContent), null, { timeout: 15000 });
    const msg = await p.textContent("#import-status");
    assert(msg.includes("3 vinyle(s) importé(s)") && msg.includes("testeur"), msg);
    const all = await p.evaluate(() => window.__sv.store.all());
    const mitski = all.find(x => x.title === "Be The Cowboy");
    assert(mitski.list === "collection" && mitski.color === "Rouge" && mitski.limited && mitski.boughtAt === "2025-01-10" && mitski.genre === "Indie", JSON.stringify(mitski));
    const suf = all.find(x => x.title === "Carrie & Lowell");
    assert(suf.list === "wishlist" && suf.color === "Transparent" && suf.genre === "Folk", JSON.stringify(suf));
    assert(all.filter(x => /kind of blue$/i.test(x.title) && x.list === "collection").length === 1, "doublon importé");
    await p.click("#dlg-settings [data-close]");
  });

  await T("Envoi vers Discogs : aperçu, confirmation, appels corrects", async p => {
    await p.evaluate(async () => { await window.__sv.store.add({ artist: "Sufjan Stevens", title: "Carrie & Lowell (acheté)", list: "collection", discogsId: 21 }); });
    await p.click("#btn-settings");
    await p.click("#btn-discogs-push");
    await p.waitForSelector(".push-plan", { timeout: 20000 });
    assert(p.discogsWrites.length === 0, "envoi avant confirmation !");
    const t = (await p.textContent(".push-plan")).replace(/\s+/g, " ");
    assert(t.includes("testeur") && t.includes("2 à ajouter à ta collection Discogs") && !t.includes("wantlist :") && t.includes("Retirer de ta wantlist les 1 disque"), t);
    assert(t.includes("introuvable") && t.includes("Laurel Hell"), "vinyle introuvable non signalé : " + t);
    await p.click("#btn-push-go");
    await p.waitForFunction(() => /modification\(s\) envoyée/.test(document.getElementById("push-box").textContent));
    const w = [...p.discogsWrites].sort();
    assert(JSON.stringify(w) === JSON.stringify(["DELETE /users/testeur/wants/21", "POST /users/testeur/collection/folders/1/releases/21", "POST /users/testeur/collection/folders/1/releases/7654321"]), JSON.stringify(w));
    assert((await p.textContent("#push-box")).includes("3 modification(s) envoyée(s)"), await p.textContent("#push-box"));
    // Annuler n'envoie rien
    p.discogsWrites.length = 0;
    await p.click("#btn-discogs-push");
    await p.waitForSelector(".push-plan", { timeout: 20000 });
    if (await p.$("#btn-push-cancel")) await p.click("#btn-push-cancel");
    assert(p.discogsWrites.length === 0, "envoi malgré l'annulation");
    await p.click("#dlg-settings [data-close]");
    await p.evaluate(() => window.__sv.store.remove(window.__sv.store.all().find(x => x.title === "Carrie & Lowell (acheté)").id));
  });

  await T("Simplifications : sauvegarde rangée dans « Avancé »", async p => {
    await p.click("#btn-settings");
    assert(!(await p.isVisible("#btn-export")), "export visible sans ouvrir Avancé");
    await p.click(".advanced summary");
    assert(await p.isVisible("#btn-export"), "export introuvable dans Avancé");
    await p.click("#dlg-settings [data-close]");
  });

  await T("Photos perso envoyées en ligne quand on est connecté", async p => {
    await p.evaluate(async () => { await window.__sv.store.add({ artist: "Vieux", title: "Photo locale", list: "collection", cover: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP" }); });
    await fakeSupabase(p);
    const n = await p.evaluate(() => window.__sv.store.migrateCovers());
    assert(n === 1, `migration: ${n}`);
    await p.click('.tab[data-list="collection"]');
    await p.click("#btn-add");
    await p.fill("#f-artist", "Groupe"); await p.fill("#f-title", "Photo en ligne");
    await p.setInputFiles("#f-cover-file", path.join(FX, "cover.png"));
    await p.waitForSelector('#cover-results img[alt="Pochette importée"]');
    await p.click("#btn-save");
    await p.waitForFunction(() => window.__sv.store.all().some(x => x.title === "Photo en ligne"), null, { timeout: 5000 })
      .catch(async () => { throw new Error("non enregistré : " + await p.evaluate(() => [document.getElementById("toast").textContent, document.getElementById("dlg-edit").open].join(" | "))); });
    const r = await p.evaluate(() => window.__sv.store.all().find(x => x.title === "Photo en ligne"));
    assert(r.cover.startsWith("https://opsntmiflwqkxngbrbbb.supabase.co/storage/v1/object/public/covers/user-1/"), r.cover.slice(0, 80));
    const up = await p.evaluate(() => window.__fakeDb.uploads);
    assert(up.length === 2 && up.every(u => u.size > 100 || u.size > 0), JSON.stringify(up));
  });

  await T("Partage de la wishlist : créer, copier, désactiver", async p => {
    await p.click("#btn-settings");
    await p.waitForSelector("#btn-share-create");
    await p.click("#btn-share-create");
    await p.waitForSelector("#share-url");
    const url = await p.inputValue("#share-url");
    assert(url.endsWith("?share=11111111-2222-4333-8444-555555555555"), url);
    await p.click("#btn-share-revoke");
    await p.waitForSelector("#btn-share-create");
    await p.click("#dlg-settings [data-close]");
  });

  await T("Scan hors connexion : code gardé puis ajouté au retour du réseau", async p => {
    await p.evaluate(() => window.__sv.store.remove(window.__sv.store.all().find(x => x.discogsId === 7654321 && x.list === "wishlist").id));
    await p.evaluate(async () => { const s = window.__sv.store; for (const r of s.all().filter(x => /kind of blue/i.test(x.title))) await s.remove(r.id); });
    await ctx.setOffline(true);
    await p.click("#btn-scan");
    await p.fill("#f-manual-barcode", "888751119215");
    await p.click("#form-barcode button");
    await p.waitForFunction(() => /Pas de réseau|Réseau trop faible/.test(document.getElementById("scan-status").textContent));
    assert((await p.textContent("#scan-queue")).includes("888751119215"), "code absent de la file");
    await p.click("#dlg-scan [data-close]");
    await ctx.setOffline(false);
    await p.evaluate(() => window.__sv.flushScanQueue());
    await p.waitForFunction(() => window.__sv.store.all().some(r => r.discogsId === 7654321 && r.list === "wishlist"), null, { timeout: 15000 });
    const r = await p.evaluate(() => window.__sv.store.all().find(r => r.discogsId === 7654321 && r.list === "wishlist"));
    assert(r.color === "Bleu translucide" && r.barcode, JSON.stringify(r));
    assert(await p.evaluate(() => (JSON.parse(localStorage.getItem("sv.scanQueue.v1")) || []).length === 0), "file non vidée");
  });
  await ctx.close();

  // Vue partagée (lecture seule) via le vrai client Supabase, réponses simulées
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const p2 = await ctx2.newPage();
  const cover = fs.readFileSync(path.join(FX, "cover.png"));
  await p2.route("https://coverartarchive.org/**", r => r.fulfill({ body: cover, contentType: "image/png" }));
  await p2.route("https://opsntmiflwqkxngbrbbb.supabase.co/rest/v1/rpc/shared_wishlist", r => {
    const body = JSON.parse(r.request().postData() || "{}");
    if (body.share_token !== "11111111-2222-4333-8444-555555555555") return r.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    return r.fulfill({ contentType: "application/json", body: JSON.stringify([{ id: "a", artist: "Sufjan Stevens", title: "Carrie & Lowell", year: "2015", color: "Transparent", cover: "https://coverartarchive.org/x" }]) });
  });
  await test(`[${pass}] v1.2 Lien partagé : wishlist en lecture seule`, async p => {
    await p.goto(BASE + "?share=11111111-2222-4333-8444-555555555555");
    await p.waitForSelector(".shared-view .card");
    assert((await p.textContent(".shared-view")).includes("Carrie & Lowell"), "disque absent");
    assert(!(await p.isVisible("#btn-add")) && !(await p.isVisible("#btn-scan")) && !(await p.isVisible(".tabs")), "boutons de modification visibles");
  }, p2);
  await ctx2.close();
}

(async () => {
  const server = serve();
  const y4m = path.join(FX, "barcode.y4m");
  if (!fs.existsSync(y4m)) require("child_process").execSync(`ffmpeg -loglevel error -y -loop 1 -i "${path.join(FX, "barcode.png")}" -t 3 -pix_fmt yuv420p -r 10 "${y4m}"`);
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || "/usr/bin/google-chrome",
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${y4m}`],
  });
  for (let i = 1; i <= PASSES; i++) { await run(browser, i); await runV12(browser, i); }
  await browser.close(); server.close();
  const ko = results.filter(r => !r.ok);
  console.log(`\n${results.length - ko.length}/${results.length} tests réussis sur ${PASSES} passe(s).`);
  fs.writeFileSync(path.join(__dirname, "last-run.json"), JSON.stringify(results, null, 1));
  process.exit(ko.length ? 1 : 0);
})();
