// Stockage des vinyles : local (localStorage) et, si configuré, synchronisé via Supabase.
const LS_RECORDS = "sv.records.v1";
const LS_SETTINGS = "sv.settings.v1";

function readLS(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function writeLS(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { globalThis.dispatchEvent?.(new Event("sv-storage-full")); /* quota ou mode privé */ }
}

export function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16);
  });
}

export class Store {
  constructor(config = {}) {
    this.records = readLS(LS_RECORDS, []);
    this.settings = readLS(LS_SETTINGS, {});
    this.listeners = new Set();
    this.sb = null;
    this.user = null;
    const { supabaseUrl, supabaseAnonKey } = config;
    if (supabaseUrl && supabaseAnonKey && globalThis.supabase?.createClient) {
      this.sb = globalThis.supabase.createClient(supabaseUrl, supabaseAnonKey);
    }
  }

  get syncEnabled() { return !!this.sb; }
  get signedIn() { return !!this.user; }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { this.listeners.forEach(fn => fn(this.records)); }
  persist() { writeLS(LS_RECORDS, this.records); this.emit(); }

  async init() {
    if (!this.sb) return;
    const { data } = await this.sb.auth.getSession();
    this.user = data.session?.user ?? null;
    this.sb.auth.onAuthStateChange(async (_e, session) => {
      const was = this.user?.id;
      this.user = session?.user ?? null;
      if (this.user && this.user.id !== was) { await this.pull(true); this.migrateCovers().catch(() => {}); }
      this.emit();
    });
    if (this.user) { await this.pull(true); this.migrateCovers().catch(() => {}); }
  }

  async signIn(email) {
    if (!this.sb) throw new Error("Synchro non configurée");
    const redirect = location.origin + location.pathname;
    const { error } = await this.sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirect } });
    if (error) throw error;
  }
  async signOut() { if (this.sb) await this.sb.auth.signOut(); this.user = null; this.emit(); }

  // Récupère les données distantes ; fusionne les ajouts locaux faits hors connexion.
  async pull(merge = false) {
    if (!this.sb || !this.user) return;
    const { data, error } = await this.sb.from("vinyls").select("id,data,updated_at");
    if (error) { console.warn(error); return; }
    const remote = new Map(data.map(r => [r.id, r.data]));
    if (merge) {
      const toPush = this.records.filter(r => {
        const other = remote.get(r.id);
        return !other || (r.updatedAt || 0) > (other.updatedAt || 0);
      });
      for (const r of toPush) remote.set(r.id, r);
      if (toPush.length) await this.sb.from("vinyls").upsert(toPush.map(r => ({ id: r.id, data: r })));
    }
    this.records = [...remote.values()];
    this.persist();
    const s = await this.sb.from("settings").select("data").maybeSingle();
    if (s.data?.data) { this.settings = { ...this.settings, ...s.data.data }; writeLS(LS_SETTINGS, this.settings); }
  }

  async remoteUpsert(rec) {
    if (!this.sb || !this.user) return;
    const { error } = await this.sb.from("vinyls").upsert({ id: rec.id, data: rec });
    if (error) console.warn(error);
  }

  all() { return this.records; }
  get(id) { return this.records.find(r => r.id === id); }

  findDuplicate({ artist, title, barcode }, exceptId) {
    const norm = s => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
    return this.records.find(r => r.id !== exceptId && (
      (barcode && r.barcode && norm(r.barcode) === norm(barcode)) ||
      (artist && title && norm(r.artist) === norm(artist) && norm(r.title) === norm(title))
    ));
  }

  async add(data) {
    const now = Date.now();
    const rec = { ...data, id: uid(), addedAt: now, updatedAt: now };
    this.records = [rec, ...this.records];
    this.persist();
    await this.remoteUpsert(rec);
    return rec;
  }

  async update(id, patch) {
    const i = this.records.findIndex(r => r.id === id);
    if (i < 0) return null;
    const rec = { ...this.records[i], ...patch, id, updatedAt: Date.now() };
    this.records = this.records.map(r => r.id === id ? rec : r);
    this.persist();
    await this.remoteUpsert(rec);
    return rec;
  }

  async remove(id) {
    this.records = this.records.filter(r => r.id !== id);
    this.persist();
    if (this.sb && this.user) {
      const { error } = await this.sb.from("vinyls").delete().eq("id", id);
      if (error) console.warn(error);
    }
  }

  async importMany(list) {
    const known = new Set(this.records.map(r => r.id));
    const fresh = list.filter(r => r && r.artist && r.title).map(r => ({
      ...r, id: r.id && !known.has(r.id) ? r.id : uid(), updatedAt: Date.now(), addedAt: r.addedAt || Date.now()
    }));
    this.records = [...fresh, ...this.records];
    this.persist();
    if (this.sb && this.user && fresh.length) await this.sb.from("vinyls").upsert(fresh.map(r => ({ id: r.id, data: r })));
    return fresh.length;
  }

  /* ---------- Photos perso (Supabase Storage, bucket « covers ») ---------- */
  // Envoie une image (data URL) en ligne et renvoie son adresse ; sans connexion, garde la data URL.
  async uploadCover(dataUrl) {
    if (!this.sb || !this.user || !String(dataUrl).startsWith("data:")) return dataUrl;
    try {
      const blob = await (await fetch(dataUrl)).blob();
      const path = `${this.user.id}/${uid()}.jpg`;
      const { error } = await this.sb.storage.from("covers").upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      return this.sb.storage.from("covers").getPublicUrl(path).data.publicUrl;
    } catch (e) {
      console.warn("Envoi de la photo impossible, gardée dans la fiche", e);
      return dataUrl;
    }
  }

  // Déplace en ligne les photos encore stockées dans les fiches (après connexion).
  async migrateCovers() {
    if (!this.sb || !this.user) return 0;
    let n = 0;
    for (const r of this.records.filter(r => String(r.cover || "").startsWith("data:"))) {
      const url = await this.uploadCover(r.cover);
      if (url !== r.cover) { await this.update(r.id, { cover: url }); n++; }
    }
    return n;
  }

  /* ---------- Partage de la wishlist ---------- */
  async getShareToken(create = false) {
    if (!this.sb || !this.user) return null;
    const { data } = await this.sb.from("shares").select("token").maybeSingle();
    if (data?.token || !create) return data?.token || null;
    const ins = await this.sb.from("shares").insert({}).select("token").single();
    if (ins.error) throw ins.error;
    return ins.data.token;
  }
  async revokeShare() {
    if (!this.sb || !this.user) return;
    await this.sb.from("shares").delete().eq("user_id", this.user.id);
  }
  async fetchShared(token) {
    if (!this.sb) throw new Error("Synchro non configurée");
    const { data, error } = await this.sb.rpc("shared_wishlist", { share_token: token });
    if (error) throw error;
    return (data || []).map(x => x.shared_wishlist ?? x);
  }

  getSetting(k) { return this.settings[k]; }
  async setSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    writeLS(LS_SETTINGS, this.settings);
    if (this.sb && this.user) await this.sb.from("settings").upsert({ user_id: this.user.id, data: this.settings });
  }
}
