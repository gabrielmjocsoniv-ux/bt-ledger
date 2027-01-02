/* Connects the ledger to its own Supabase database, with login, live sync and backups. */
(() => {
  const CFG = window.LEDGER_CONFIG || {};
  const configured = CFG.url && !/HERE/.test(CFG.url) && CFG.anonKey && !/HERE/.test(CFG.anonKey);
  const $ = id => document.getElementById(id);
  const err = (code, message) => Object.assign(new Error(message), { code, message });

  /* ---------- login + account UI ---------- */
  const ui = document.createElement("div");
  ui.innerHTML = `
  <div class="auth" id="authScreen">
    <form class="auth-card" id="authForm" autocomplete="on">
      <div class="auth-mono">B&amp;T</div>
      <h1>Bryle &amp; Tintin</h1>
      <p class="auth-sub">Our household ledger</p>
      <div class="field"><label for="authEmail">Email</label><input id="authEmail" type="email" autocomplete="username" required></div>
      <div class="field"><label for="authPass">Password</label><input id="authPass" type="password" autocomplete="current-password" required></div>
      <button class="btn" type="submit" id="authBtn">Sign in</button>
      <p class="auth-err" id="authErr" hidden></p>
      <p class="auth-note"><button type="button" class="auth-link" id="authForgot">Forgot password?</button></p>
      <p class="auth-note">Private to the two of us. Your data stays in our own database.</p>
    </form>
  </div>
  <div class="auth" id="resetScreen" hidden>
    <form class="auth-card" id="resetForm">
      <div class="auth-mono">B&amp;T</div>
      <h1>New password</h1>
      <p class="auth-sub" id="resetSub">Choose a new password for this login.</p>
      <div class="field"><label for="resetPass">New password</label><input id="resetPass" type="password" autocomplete="new-password" minlength="8" required></div>
      <div class="field"><label for="resetPass2">Type it again</label><input id="resetPass2" type="password" autocomplete="new-password" minlength="8" required></div>
      <button class="btn" type="submit" id="resetBtn">Save password</button>
      <p class="auth-err" id="resetErr" hidden></p>
    </form>
  </div>
  <style>.auth-link{background:none;border:0;padding:0;font:inherit;color:inherit;text-decoration:underline;cursor:pointer}</style>
  <button type="button" class="acct-btn" id="acctBtn" aria-label="Account and backups" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg></button>
  <div class="scrim" id="acctScrim" hidden></div>
  <div class="sheet" id="acctSheet" role="dialog" aria-modal="true" aria-labelledby="acctTitle" hidden>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px"><h2 id="acctTitle">Account</h2><button type="button" class="icon-btn" id="acctClose" aria-label="Close">✕</button></div>
    <div class="stat-list"><div><span>Signed in as</span><b id="acctEmail"></b></div><div><span>Live sync</span><b id="acctLive">Connecting…</b></div><div><span>Stored items</span><b id="acctCount"></b></div><div><span>Claude inbox</span><b id="acctInbox">Not connected</b></div></div>
    <div class="actions"><button type="button" class="btn ghost" id="bkExport">Download backup</button><label class="btn ghost" for="bkFile" style="cursor:pointer">Import backup</label><input type="file" id="bkFile" accept="application/json,.json" hidden></div>
    <p class="note" id="bkNote">A backup is a single file with every entry, budget, account and goal. Importing adds or replaces items with the same ID and never deletes anything.</p>
    <div class="actions" style="justify-content:flex-end"><button type="button" class="btn" id="signOut">Sign out</button></div>
  </div>
  <div class="banner empty-banner" id="emptyBanner" hidden><b>Your ledger is empty.</b> Import the backup file from Claude to bring over everything from BT Tracker. <label for="bkFile2" class="btn" style="margin-left:8px;cursor:pointer;display:inline-block;padding:8px 12px">Choose backup file</label><input type="file" id="bkFile2" accept="application/json,.json" hidden></div>`;
  document.body.appendChild(ui);
  const mainIn = document.querySelector(".main-in");
  if (mainIn) mainIn.insertBefore($("emptyBanner"), mainIn.children[1] || null);

  const showErr = m => { const e = $("authErr"); e.textContent = m; e.hidden = !m; e.style.color = ""; };
  if (!configured) { showErr("Setup isn't finished: the database address and key haven't been added to config.js yet."); $("authBtn").disabled = true; }

  /* ---------- store ---------- */
  const sb = configured ? window.supabase.createClient(CFG.url, CFG.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } }) : null;
  let resolveReady; const ready = new Promise(r => resolveReady = r);
  const cache = {}, collL = {}, docL = {};
  const coll = c => (cache[c] = cache[c] || new Map());
  const snapDoc = (id, data) => ({ id, exists: data !== undefined, data: () => data, metadata: { fromCache: false, hasPendingWrites: false } });
  const qs = c => { const docs = [...coll(c).entries()].sort((a, b) => a[0] < b[0] ? -1 : 1).map(([id, d]) => snapDoc(id, d)); return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } }; };
  const emitTimers = {};
  function emit(c, id) {
    (docL[c + "/" + id] || []).forEach(cb => { try { cb(snapDoc(id, coll(c).get(id))); } catch (e) { console.error(e); } });
    clearTimeout(emitTimers[c]); emitTimers[c] = setTimeout(() => (collL[c] || []).forEach(cb => { try { cb(qs(c)); } catch (e) { console.error(e); } }), 16);
  }
  const total = () => Object.values(cache).reduce((a, m) => a + m.size, 0);
  async function loadAll() {
    Object.keys(cache).forEach(k => cache[k].clear());
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from("docs").select("collection,id,data").order("collection").order("id").range(from, from + 999);
      if (error) throw err("unavailable", error.message);
      data.forEach(r => coll(r.collection).set(r.id, r.data));
      if (data.length < 1000) break;
    }
  }
  const emitAll = () => { new Set([...Object.keys(cache), ...Object.keys(collL)]).forEach(c => { clearTimeout(emitTimers[c]); (collL[c] || []).forEach(cb => cb(qs(c))); }); Object.keys(docL).forEach(k => { const [c, id] = k.split("/"); docL[k].forEach(cb => cb(snapDoc(id, coll(c).get(id)))); }); };
  let channel = null;
  function live() {
    if (channel) sb.removeChannel(channel);
    channel = sb.channel("docs-live").on("postgres_changes", { event: "*", schema: "public", table: "docs" }, p => {
      if (p.eventType === "DELETE") { const o = p.old || {}; if (o.collection) { coll(o.collection).delete(o.id); emit(o.collection, o.id); } }
      else { const n = p.new; if (n && n.collection) { coll(n.collection).set(n.id, n.data); emit(n.collection, n.id); } }
      refreshAcct();
    }).subscribe(st => { const el = $("acctLive"); if (el) el.textContent = st === "SUBSCRIBED" ? "On" : st === "CLOSED" ? "Off" : "Reconnecting…"; });
  }
  const mapErr = e => err(/row-level security|42501|permission/i.test((e.code || "") + " " + (e.message || "")) ? "invalid_argument" : "unavailable", e.message || "Request failed");
  async function put(c, id, data) {
    const prev = coll(c).get(id); coll(c).set(id, data); emit(c, id);
    const { error } = await sb.from("docs").upsert({ collection: c, id, data, updated_at: new Date().toISOString() });
    if (error) { if (prev === undefined) coll(c).delete(id); else coll(c).set(id, prev); emit(c, id); throw mapErr(error); }
  }
  const isObj = v => v && typeof v === "object" && !Array.isArray(v);
  const merge = (a, b) => { const o = { ...a }; for (const k in b) { if (isObj(b[k]) && b[k].__delete__) delete o[k]; else o[k] = isObj(b[k]) && isObj(a[k]) ? merge(a[k], b[k]) : b[k]; } return o; };
  const clone = d => JSON.parse(JSON.stringify(d));
  const genId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
  function docRef(c, id) {
    return {
      id, path: c + "/" + id,
      get: async () => snapDoc(id, coll(c).get(id)),
      set: async d => put(c, id, clone(d)),
      update: async d => { const cur = coll(c).get(id); if (cur === undefined) throw err("invalid_argument", "That item no longer exists."); return put(c, id, merge(cur, clone(d))); },
      delete: async () => { const prev = coll(c).get(id); coll(c).delete(id); emit(c, id); const { error } = await sb.from("docs").delete().match({ collection: c, id }); if (error) { if (prev !== undefined) { coll(c).set(id, prev); emit(c, id); } throw mapErr(error); } },
      onSnapshot: next => { const k = c + "/" + id; (docL[k] = docL[k] || new Set()).add(next); setTimeout(() => next(snapDoc(id, coll(c).get(id))), 0); return () => docL[k].delete(next); },
      collection: () => { throw new TypeError("Nested collections aren't used in this ledger."); }
    };
  }
  const split = p => { const s = p.split("/"); if (s.length !== 2) throw new TypeError("Path must be collection/id: " + p); return s; };
  const db = {
    doc: p => docRef(...split(p)),
    collection: c => ({
      path: c,
      doc: id => docRef(c, id || genId()),
      add: async d => { const r = docRef(c, genId()); await r.set(d); return r; },
      onSnapshot: next => { (collL[c] = collL[c] || new Set()).add(next); setTimeout(() => next(qs(c)), 0); return () => collL[c].delete(next); },
      get: async () => qs(c), where() { return this; }, orderBy() { return this; }, limit() { return this; }
    })
  };
  const downloads = { save: async ({ filename, data }) => {
    const blob = data instanceof Blob ? data : new Blob([data], { type: /\.json$/.test(filename) ? "application/json" : /\.csv$/.test(filename) ? "text/csv" : "text/plain" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); return { status: "saved" };
  } };
  window.claude = { use: async n => n === "db" ? (await ready, db) : n === "downloads" ? downloads : null };

  /* ---------- inbox: entries Claude adds to a Google Sheet ---------- */
  function csvRows(t) {
    const rows = []; let row = [], f = "", q = false;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (q) { if (ch === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
      else if (ch === '"') q = true; else if (ch === ",") { row.push(f); f = ""; }
      else if (ch === "\n" || ch === "\r") { if (ch === "\r" && t[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
      else f += ch;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows;
  }
  const isoDay = v => {
    v = (v || "").trim(); let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
    const d = new Date(v); if (!isNaN(d)) return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return null;
  };
  function inboxJsonp(sheet) {
    return new Promise((resolve, reject) => {
      const cb = "__btInbox" + Date.now(), el = document.createElement("script");
      const done = () => { delete window[cb]; el.remove(); };
      const timer = setTimeout(() => { done(); reject(new Error("timeout")); }, 15000);
      window[cb] = res => {
        clearTimeout(timer); done();
        try {
          const t = res.table, cell = c => { if (!c || c.v == null) return ""; const m = typeof c.v === "string" && c.v.match(/^Date\((\d+),(\d+),(\d+)/); return m ? `${m[1]}-${String(+m[2] + 1).padStart(2, "0")}-${m[3].padStart(2, "0")}` : (typeof c.v === "number" ? String(c.v) : String(c.f != null ? c.f : c.v)); };
          resolve([t.cols.map(c => c.label || ""), ...t.rows.map(r => (r.c || []).map(cell))]);
        } catch (e) { reject(e); }
      };
      el.onerror = () => { clearTimeout(timer); done(); reject(new Error("blocked")); };
      el.src = `https://docs.google.com/spreadsheets/d/${sheet}/gviz/tq?tqx=out:json;responseHandler:${cb}&gid=0&headers=1&t=${Date.now()}`;
      document.head.appendChild(el);
    });
  }
  let inboxBusy = false; const inboxSay = m => { const e = $("acctInbox"); if (e) e.textContent = m; };
  async function syncInbox() {
    const inbox = coll("settings").get("inbox") || {}, sheet = inbox.sheet;
    if (!sheet || !/^[A-Za-z0-9_-]{20,80}$/.test(sheet) || inboxBusy) return 0; inboxBusy = true;
    try {
      let rows;
      try {
        const r = await fetch(`https://docs.google.com/spreadsheets/d/${sheet}/gviz/tq?tqx=out:csv&gid=0&headers=1&t=${Date.now()}`);
        if (!r.ok) throw new Error("http " + r.status);
        rows = csvRows(await r.text());
      } catch (e) { rows = await inboxJsonp(sheet); } inboxSay(`Connected · checked ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`); if (rows.length < 2) return 0;
      const H = rows[0].map(h => h.trim().toLowerCase()), col = k => H.indexOf(k);
      const done = new Set(inbox.done || []);
      const add = [], sig = { ...(inbox.sig || {}) }; let upd = 0;
      rows.slice(1).forEach(c => {
        const id = (c[col("id")] || "").trim(); if (!id) return;
        const amount = Number(String(c[col("amount")] || "").replace(/[^0-9.\-]/g, "")), date = isoDay(c[col("date")]);
        if (!amount || !date) return;
        const type = /income/i.test(c[col("type")] || "") ? "income" : "expense";
        const f = { type, date, amount: Math.abs(amount), category: (c[col("category")] || "Miscellaneous").trim(), who: (c[col("who")] || "Joint").trim(), note: (c[col("note")] || "").trim() };
        const sg = [f.type, f.date, f.amount, f.category, f.who, f.note].join("|"), docId = id.replace(/[^A-Za-z0-9_-]/g, "-");
        if (!done.has(id)) { sig[id] = sg; add.push({ id, data: { ...f, nw: "Need", source: "Claude", createdAt: Date.now() } }); return; }
        /* a row Claude corrected in the sheet: apply the change once */
        const cur = coll("txns").get(docId); if (!cur) return;
        const prev = sig[id] || [cur.type, cur.date, cur.amount, cur.category, cur.who, cur.note].join("|");
        if (prev !== sg) { sig[id] = sg; upd++; add.push({ id, data: { ...cur, ...f } }); } else if (!sig[id]) sig[id] = sg;
      });
      if (!add.length) return 0;
      const now = new Date().toISOString();
      const docs = add.map(x => ({ collection: "txns", id: x.id.replace(/[^A-Za-z0-9_-]/g, "-"), data: x.data, updated_at: now }));
      add.forEach(x => done.add(x.id));
      docs.push({ collection: "settings", id: "inbox", data: { ...inbox, done: [...done], sig, updatedAt: Date.now() }, updated_at: now });
      const { error } = await sb.from("docs").upsert(docs); if (error) { inboxSay("Couldn't save entries"); return 0; }
      docs.forEach(x => { coll(x.collection).set(x.id, x.data); emit(x.collection, x.id); });
      return add.length;
    } catch (e) { inboxSay("Can't reach the sheet"); return 0; } finally { inboxBusy = false; }
  }
  const inboxToast = n => { if (!n) return; const t = document.createElement("div"); t.textContent = `Added ${n} ${n === 1 ? "entry" : "entries"} from Claude`; t.style.cssText = "position:fixed;left:50%;bottom:calc(84px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);background:#1A2B6D;color:#fff;padding:10px 16px;border-radius:12px;font-weight:600;font-size:.9rem;z-index:99;box-shadow:0 8px 24px rgba(0,0,0,.25)"; document.body.appendChild(t); setTimeout(() => t.remove(), 3500); };

  /* ---------- session ---------- */
  let email = "";
  function refreshAcct() { if ($("acctCount")) $("acctCount").textContent = total().toLocaleString(); $("emptyBanner").hidden = total() > 0; }
  async function start(session) {
    email = session.user.email || ""; $("acctEmail").textContent = email;
    $("authBtn").disabled = true; $("authBtn").textContent = "Opening the ledger…";
    try {
      const { data: mem, error: me } = await sb.from("members").select("email").eq("email", email.toLowerCase()).maybeSingle();
      if (me) throw err("unavailable", me.message);
      if (!mem) { await sb.auth.signOut(); throw err("not_member", `${email} isn't on the household list. Add it to the members table in Supabase.`); }
      await loadAll(); live(); syncInbox().then(inboxToast); setInterval(() => { if (document.visibilityState === "visible") syncInbox().then(inboxToast); }, 30000);
      document.documentElement.classList.add("authed");
      $("authScreen").hidden = true; $("acctBtn").hidden = false; refreshAcct();
      resolveReady();
    } catch (e) {
      $("authScreen").hidden = false; showErr(e.code === "not_member" ? e.message : "Couldn't reach the database. Check your connection and try again.");
      $("authBtn").disabled = false; $("authBtn").textContent = "Sign in";
    }
  }
  const hp = new URLSearchParams(location.hash.slice(1));
  const recovering = sb && hp.get("type") === "recovery" && hp.get("access_token");
  const linkErr = hp.get("error_description");
  if (linkErr) { history.replaceState(null, "", location.pathname); setTimeout(() => showErr(/expired|invalid/i.test(linkErr) ? "That reset link has expired. Tap Forgot password? to get a new one." : linkErr), 0); }
  if (recovering) {
    history.replaceState(null, "", location.pathname);
    $("authScreen").hidden = true; $("resetScreen").hidden = false;
    sb.auth.setSession({ access_token: hp.get("access_token"), refresh_token: hp.get("refresh_token") || "" }).then(({ data, error }) => {
      if (error || !data.session) { $("resetScreen").hidden = true; $("authScreen").hidden = false; showErr("That reset link has expired. Tap Forgot password? to get a new one."); return; }
      $("resetSub").textContent = `Choose a new password for ${data.session.user.email}.`; $("resetPass").focus();
    });
    $("resetForm").addEventListener("submit", async e => {
      e.preventDefault(); const er = $("resetErr"); er.hidden = true;
      const p1 = $("resetPass").value, p2 = $("resetPass2").value;
      if (p1 !== p2) { er.textContent = "The two passwords don't match."; er.hidden = false; return; }
      $("resetBtn").disabled = true; $("resetBtn").textContent = "Saving…";
      const { data, error } = await sb.auth.updateUser({ password: p1 });
      if (error) { er.textContent = error.message; er.hidden = false; $("resetBtn").disabled = false; $("resetBtn").textContent = "Save password"; return; }
      $("resetScreen").hidden = true; const { data: sd } = await sb.auth.getSession(); if (sd.session) start(sd.session);
    });
  }
  $("authForgot").onclick = async () => {
    if (!sb) return; const em = $("authEmail").value.trim().toLowerCase();
    if (!em) { showErr("Type your email above first, then tap Forgot password? again."); $("authEmail").focus(); return; }
    $("authForgot").disabled = true;
    const { error } = await sb.auth.resetPasswordForEmail(em, { redirectTo: location.origin + location.pathname });
    $("authForgot").disabled = false;
    showErr(error ? (/rate|seconds/i.test(error.message) ? "Too many tries. Wait a few minutes, then try again." : error.message) : `Check ${em} for a reset link. It opens this page so you can set a new password.`);
    $("authErr").style.color = error ? "" : "var(--good)";
  };
  if (sb) {
    if (!recovering) sb.auth.getSession().then(({ data }) => { if (data && data.session) start(data.session); else { $("authScreen").hidden = false; setTimeout(() => $("authEmail").focus(), 50); } });
    sb.auth.onAuthStateChange((ev, session) => { if (ev === "SIGNED_OUT") location.reload(); if (ev === "TOKEN_REFRESHED" && session && channel) sb.realtime.setAuth(session.access_token); });
    document.addEventListener("visibilitychange", async () => { if (document.visibilityState === "visible" && document.documentElement.classList.contains("authed")) { try { await loadAll(); emitAll(); refreshAcct(); live(); syncInbox().then(inboxToast); } catch (e) {} } });
  }
  $("authForm").addEventListener("submit", async e => {
    e.preventDefault(); if (!sb) return; showErr("");
    $("authBtn").disabled = true; $("authBtn").textContent = "Signing in…";
    const { data, error } = await sb.auth.signInWithPassword({ email: $("authEmail").value.trim().toLowerCase(), password: $("authPass").value });
    if (error) { showErr(/invalid/i.test(error.message) ? "That email and password don't match." : error.message); $("authBtn").disabled = false; $("authBtn").textContent = "Sign in"; return; }
    start(data.session);
  });

  /* ---------- account sheet + backups ---------- */
  const openAcct = () => { refreshAcct(); $("acctScrim").hidden = false; $("acctSheet").hidden = false; };
  const closeAcct = () => { $("acctScrim").hidden = true; $("acctSheet").hidden = true; };
  $("acctBtn").onclick = openAcct; $("acctClose").onclick = closeAcct; $("acctScrim").onclick = closeAcct;
  $("signOut").onclick = async () => { await sb.auth.signOut(); };
  $("bkExport").onclick = () => {
    const docs = []; Object.entries(cache).forEach(([c, m]) => m.forEach((data, id) => docs.push({ collection: c, id, data })));
    const d = new Date(), stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    downloads.save({ filename: `bt-ledger-backup-${stamp}.json`, data: JSON.stringify({ app: "bt-ledger", version: 1, exportedAt: d.toISOString(), docs }) });
  };
  async function importFile(file, noteEl) {
    if (!file) return; const say = m => { noteEl.textContent = m; };
    try {
      const j = JSON.parse(await file.text()); const docs = Array.isArray(j.docs) ? j.docs : null;
      if (!docs || !docs.every(x => x && typeof x.collection === "string" && typeof x.id === "string" && x.data && typeof x.data === "object")) throw new Error("That file isn't a ledger backup.");
      for (let i = 0; i < docs.length; i += 100) {
        say(`Importing ${Math.min(i + 100, docs.length)} of ${docs.length}…`);
        const { error } = await sb.from("docs").upsert(docs.slice(i, i + 100).map(x => ({ collection: x.collection, id: x.id, data: x.data, updated_at: new Date().toISOString() })));
        if (error) throw mapErr(error);
      }
      await loadAll(); emitAll(); refreshAcct(); say(`Imported ${docs.length} items. Everything is in.`); syncInbox().then(inboxToast);
    } catch (e) { say(e.code === "invalid_argument" ? "This login isn't allowed to save. Check the members list in Supabase." : (e.message || "Import failed.")); }
  }
  $("bkFile").onchange = e => { importFile(e.target.files[0], $("bkNote")); e.target.value = ""; };
  $("bkFile2").onchange = e => { const b = $("emptyBanner"); const n = document.createElement("span"); n.className = "note"; n.style.marginLeft = "8px"; b.appendChild(n); importFile(e.target.files[0], n); e.target.value = ""; };
})();
