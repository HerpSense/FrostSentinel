import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, onAuthStateChanged, signOut, deleteUser, reauthenticateWithPopup } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, onSnapshot, setDoc, deleteDoc, getDoc, getDocs, query, where, writeBatch, arrayUnion, arrayRemove, deleteField } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { getMessaging, getToken, isSupported, onMessage } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging.js";

const CFG = self.FZ_CONFIG;
const $ = id => document.getElementById(id);

// Kategóriák és becsült eltarthatóság hónapban (feltételezés, a lejárat mindig átírható)
const CATS = [["hus","Hús (egészben)",6],["daralt","Darált hús",3],["baromfi","Baromfi",9],["hal","Hal, tenger gyümölcsei",4],["zoldseg","Zöldség",10],["gyumolcs","Gyümölcs",10],["kesz","Főtt / kész étel",3],["pek","Kenyér, pékáru",3],["egyeb","Egyéb",6]];
const cat = k => CATS.find(c => c[0] === k) || CATS[8];
const pad = n => String(n).padStart(2, "0");
const ymd = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const parse = s => { const [y, m, d] = String(s).split("-").map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const addMonths = (s, m) => { const d = parse(s); d.setMonth(d.getMonth() + m); return ymd(d); };
const daysLeft = s => Math.round((parse(s) - today()) / 864e5);
const huDate = s => { const d = parse(s); return d.getFullYear() + ". " + pad(d.getMonth() + 1) + ". " + pad(d.getDate()) + "."; };
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);

let items = [], filter = "all", editing = null, undoData = null, undoT = 0, loaded = false, warnDays = 7, user = null, unsub = [], hid = null, house = null, unsubUser = null, unsubHouse = null;
let notifInit = false;
const FILTERS = [["all", "Mind"], ["soon", "Hamarosan lejár"], ["gone", "Lejárt"]];
$("fCat").innerHTML = CATS.map(c => `<option value="${c[0]}">${esc(c[1])} (kb. ${c[2]} hó)</option>`).join("");

// ---------- Service worker (offline + háttér push) ----------
let swReg = null;
if ("serviceWorker" in navigator) {
  swReg = await navigator.serviceWorker.register("sw.js").catch(() => null);
}

// ---------- Firebase ----------
if (!CFG || String(CFG.firebase.apiKey).startsWith("IDE_")) {
  $("sync").textContent = "Hiányzik a Firebase beállítás (config.js).";
  throw new Error("config.js nincs kitöltve");
}
const app = initializeApp(CFG.firebase);
const auth = getAuth(app);
const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });

$("loginBtn").addEventListener("click", async () => {
  const p = new GoogleAuthProvider();
  $("loginMsg").textContent = "";
  try { await signInWithPopup(auth, p); }
  catch (e) {
    if (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment") { await signInWithRedirect(auth, p); }
    else if (e.code !== "auth/popup-closed-by-user") $("loginMsg").textContent = "Nem sikerült belépni: " + e.code;
  }
});
$("sOut").addEventListener("click", () => signOut(auth));
$("hOut").addEventListener("click", () => signOut(auth));

// Adatok helye: households/{hid}/items, /tokens, /settings/main. users/{uid} = melyik háztartás. invites/{kód} = { hid }.
const H = (...p) => doc(db, "households", hid, ...p);
const HC = n => collection(db, "households", hid, n);
const CODE_ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => { const r = crypto.getRandomValues(new Uint32Array(8)); return [...r].map(x => CODE_ABC[x % CODE_ABC.length]).join(""); };
const normCode = s => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const fmtCode = c => c ? c.slice(0, 4) + "-" + c.slice(4) : "";
const firstName = () => (user?.displayName || user?.email || "").split(/[ @]/)[0].slice(0, 40);

function stopData() { unsub.forEach(f => f()); unsub = []; }
function stopAll() { stopData(); unsubHouse?.(); unsubHouse = null; unsubUser?.(); unsubUser = null; hid = null; house = null; items = []; }
function showHouseScreen(msg) {
  if (typeof closeSettings === "function") try { closeSettings(); } catch (e) {}
  stopData(); unsubHouse?.(); unsubHouse = null; hid = null; house = null; items = [];
  $("login").hidden = true; $("app").hidden = true; $("house").hidden = false;
  $("hMsg").textContent = msg || ""; $("sync").textContent = "Válassz háztartást."; render();
}

onAuthStateChanged(auth, u => {
  user = u; stopAll(); notifInit = false;
  if (!u) { $("login").hidden = false; $("app").hidden = true; $("house").hidden = true; $("sync").textContent = "Nincs bejelentkezve."; render(); return; }
  $("login").hidden = true;
  $("sWho").textContent = "Bejelentkezve: " + u.email;
  $("sync").textContent = "Betöltés…";
  unsubUser = onSnapshot(doc(db, "users", u.uid), s => {
    const h = s.data()?.hid;
    if (h && h === pendingHid) return; // mentés folyamatban, a végén magunk nyitjuk meg
    if (!h) { showHouseScreen(); return; }
    if (h !== hid) openHouse(h);
  }, err => { $("sync").textContent = "Hiba: " + err.code; });
});

// A szerver egy frissen létrehozott vagy épp csatlakozott háztartásnál pár pillanatig még
// "nincs hozzáférés"-t mondhat, ezért néhányszor újrapróbáljuk, mielőtt hibát jeleznénk.
let pendingHid = null;
function openHouse(h, tries = 0) {
  stopData(); unsubHouse?.(); unsubHouse = null; hid = h; house = null; loaded = false; items = [];
  $("sync").textContent = "Háztartás megnyitása…"; if (!$("house").hidden) $("hMsg").textContent = "Háztartás megnyitása…";
  const retry = msg => {
    unsubHouse?.(); unsubHouse = null;
    if (tries < 4) setTimeout(() => { if (hid === h && !house) openHouse(h, tries + 1); }, 1200 * (tries + 1));
    else showHouseScreen(msg);
  };
  unsubHouse = onSnapshot(doc(db, "households", h), { includeMetadataChanges: true }, s => {
    const d = s.data();
    if (!d || !(d.members || []).includes(user.uid)) {
      if (s.metadata.fromCache || s.metadata.hasPendingWrites) return; // még nincs végleges válasz
      if (house) { showHouseScreen("Már nem vagy tagja ennek a háztartásnak. Hozz létre újat, vagy csatlakozz kóddal."); return; }
      retry("Már nem vagy tagja ennek a háztartásnak. Hozz létre újat, vagy csatlakozz kóddal."); return;
    }
    const first = !house; house = d; renderHouse();
    if (first) startData();
  }, () => retry("Ehhez a háztartáshoz nincs hozzáférésed. Hozz létre újat, vagy csatlakozz kóddal."));
}

function renderHouse() {
  $("house").hidden = true; $("app").hidden = false;
  $("hhName").textContent = house.name || "Háztartás";
  $("hhCode").value = fmtCode(house.code);
  const names = Object.values(house.names || {}).filter(Boolean);
  $("hhMembers").textContent = `Tagok (${(house.members || []).length}): ` + (names.join(", ") || "-");
}

function startData() {
  $("sync").textContent = "Szinkronizálás…"; render();
  unsub.push(onSnapshot(HC("items"), { includeMetadataChanges: true }, snap => {
    loaded = true;
    items = snap.docs.map(d => ({ ...d.data(), id: d.id })).filter(i => i.name && i.expiresAt);
    $("sync").textContent = (house?.name ? house.name + " · " : "") + (snap.metadata.fromCache ? "Offline: a legutóbb szinkronizált lista látszik." : "Szinkronizálva " + new Date().toLocaleTimeString("hu-HU", { hour: "2-digit", minute: "2-digit" }));
    render();
  }, err => { loaded = true; render(); $("sync").textContent = "Szinkronizálási hiba: " + err.code; }));
  unsub.push(onSnapshot(H("settings", "main"), s => {
    applyPlacesDoc(s.data()); applyUnitsDoc(s.data());
    const v = Number(s.data()?.warnDays); warnDays = v >= 1 && v <= 60 ? v : 7; $("sDays").value = warnDays; render();
  }, () => {}));
  if (!notifInit) { notifInit = true; setupNotifUi(); }
  // Üzemeltető elérhetősége (nem nyilvános, a Firestore public/contact dokumentumból)
  getDoc(doc(db, "public", "contact")).then(s => {
    const c = s.data() || {};
    $("contact").innerHTML = c.email ? `Üzemeltető: ${esc(c.name || "")} · <a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : "Üzemeltető elérhetősége: még nincs megadva.";
  }).catch(() => { $("contact").textContent = "Üzemeltető elérhetősége: most nem tölthető be."; });
}

// ---------- Háztartás létrehozása, csatlakozás, kilépés ----------
$("hCreate").addEventListener("click", async () => {
  const name = $("hName").value.trim(); if (!name) { $("hMsg").textContent = "Adj nevet a háztartásnak."; return; }
  $("hCreate").disabled = true; $("hMsg").textContent = "Létrehozás…";
  for (let tries = 0; tries < 3; tries++) {
    const code = newCode(), ref = doc(collection(db, "households"));
    const b = writeBatch(db);
    b.set(ref, { name, owner: user.uid, members: [user.uid], names: { [user.uid]: firstName() }, code, createdAt: Date.now() });
    b.set(doc(db, "invites", code), { hid: ref.id });
    b.set(doc(db, "users", user.uid), { hid: ref.id });
    pendingHid = ref.id;
    try { await b.commit(); pendingHid = null; $("hMsg").textContent = ""; $("hName").value = ""; $("hCreate").disabled = false; openHouse(ref.id); return; }
    catch (e) { pendingHid = null; if (e.code !== "permission-denied") { $("hMsg").textContent = "Nem sikerült: " + e.code; break; } }
  }
  if (!$("hMsg").textContent.startsWith("Nem")) $("hMsg").textContent = "Nem sikerült létrehozni, próbáld újra.";
  $("hCreate").disabled = false;
});
$("hJoin").addEventListener("click", async () => {
  const code = normCode($("hCode").value);
  if (code.length !== 8) { $("hMsg").textContent = "A kód 8 karakter, például ABCD-2345."; return; }
  $("hJoin").disabled = true; $("hMsg").textContent = "Csatlakozás…";
  try {
    const inv = await getDoc(doc(db, "invites", code));
    if (!inv.exists()) { $("hMsg").textContent = "Nincs ilyen meghívókód. Nézd meg újra a betűket."; return; }
    const h = inv.data().hid;
    const already = await getDoc(doc(db, "households", h)).then(s => (s.data()?.members || []).includes(user.uid)).catch(() => false);
    const b = writeBatch(db);
    if (!already) b.update(doc(db, "households", h), { members: arrayUnion(user.uid), ["names." + user.uid]: firstName(), joinedWith: code });
    b.set(doc(db, "users", user.uid), { hid: h });
    pendingHid = h;
    await b.commit(); pendingHid = null; $("hMsg").textContent = ""; $("hCode").value = ""; openHouse(h);
  } catch (e) { pendingHid = null; $("hMsg").textContent = e.code === "permission-denied" ? "Nem sikerült csatlakozni. Lehet, hogy a háztartás megtelt (legfeljebb 10 tag)." : "Nem sikerült csatlakozni: " + (e.code || e.message); }
  finally { $("hJoin").disabled = false; }
});
$("hCode").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); $("hJoin").click(); } });
$("hhShare").addEventListener("click", async () => {
  const c = $("hhCode").value; if (!c) return;
  const text = `Csatlakozz a „${house?.name || "háztartás"}” fagyasztó-listájához a FrostSentinel appban. Meghívókód: ${c}\n${location.origin + location.pathname}`;
  try { if (navigator.share) await navigator.share({ title: "FrostSentinel meghívó", text }); else { await navigator.clipboard.writeText(text); toast("Meghívó kimásolva."); } } catch (e) {}
});
// ---------- Fiók és adatok törlése ----------
// Sorrend: saját értesítési azonosítók, a termékeknél a név, ha utolsó tag: az egész háztartás,
// különben kilépés; végül a users dokumentum és a Google-belépési fiók.
async function deleteMyData() {
  const me = user.uid, h = hid;
  if (h) {
    const hs = await getDoc(doc(db, "households", h));
    const hd = hs.data() || {}, last = (hd.members || []).length <= 1;
    const ops = [];
    (await getDocs(query(HC("tokens"), where("uid", "==", me)))).forEach(d => ops.push(b => b.delete(d.ref)));
    const its = await getDocs(HC("items"));
    if (last) {
      its.forEach(d => ops.push(b => b.delete(d.ref)));
      (await getDocs(HC("settings"))).forEach(d => ops.push(b => b.delete(d.ref)));
      if (hd.code) ops.push(b => b.delete(doc(db, "invites", hd.code)));
    } else {
      its.forEach(d => { if (d.data().addedBy === me) ops.push(b => b.update(d.ref, { addedBy: deleteField(), addedByName: deleteField() })); });
    }
    for (let i = 0; i < ops.length; i += 400) { const b = writeBatch(db); ops.slice(i, i + 400).forEach(f => f(b)); await b.commit(); }
    const fin = writeBatch(db);
    if (last) fin.delete(doc(db, "households", h));
    else fin.update(doc(db, "households", h), { members: arrayRemove(me), ["names." + me]: deleteField() });
    fin.delete(doc(db, "users", me));
    stopAll();
    await fin.commit();
  } else {
    stopAll();
    await deleteDoc(doc(db, "users", me)).catch(() => {});
  }
  try { await deleteUser(auth.currentUser); }
  catch (e) {
    if (e.code !== "auth/requires-recent-login") throw e;
    await reauthenticateWithPopup(auth.currentUser, new GoogleAuthProvider());
    await deleteUser(auth.currentUser);
  }
}
$("delAcc").addEventListener("click", async () => {
  const alone = (house?.members || []).length <= 1;
  const msg = "Biztosan törlöd a fiókodat és az adataidat? Ez nem vonható vissza.\n\n" + (alone
    ? "Te vagy a háztartás egyetlen tagja, ezért a teljes lista (minden termék, hűtő és beállítás) is törlődik."
    : "A háztartás közös listája a többi tagnak megmarad, csak a te neved és a telefonjaid értesítései törlődnek.");
  if (!confirm(msg)) return;
  $("delAcc").disabled = true; $("delMsg").textContent = "Törlés folyamatban…";
  try { await deleteMyData(); closeSettings(); toast("A fiókodat és az adataidat töröltük."); }
  catch (e) { $("delMsg").textContent = "Nem sikerült teljesen törölni (" + (e.code || e.message) + "). Próbáld újra, vagy írj az üzemeltetőnek."; }
  finally { $("delAcc").disabled = false; }
});
$("hhLeave").addEventListener("click", async () => {
  if (!hid || !confirm("Biztosan kilépsz a háztartásból? A lista megmarad a többi tagnak, de ezen a fiókon nem fogod látni.")) return;
  const h = hid, b = writeBatch(db);
  b.update(doc(db, "households", h), { members: arrayRemove(user.uid), ["names." + user.uid]: deleteField() });
  b.delete(doc(db, "users", user.uid));
  try { await b.commit(); } catch (e) { toast("Nem sikerült kilépni: " + e.code); }
});

// ---------- Lista ----------
function status(it) { const d = daysLeft(it.expiresAt); return d < 0 ? "gone" : d <= warnDays ? "soon" : "ok"; }
function dayText(d) { return d < 0 ? `<b>${-d}</b><small>napja<br>lejárt</small>` : d === 0 ? `<b>ma</b><small>lejár</small>` : `<b>${d}</b><small>nap</small>`; }

function render() {
  const sorted = [...items].sort((a, b) => a.expiresAt < b.expiresAt ? -1 : a.expiresAt > b.expiresAt ? 1 : 0);
  const gone = sorted.filter(i => status(i) === "gone"), soon = sorted.filter(i => status(i) === "soon");
  $("stats").innerHTML = user && hid ? [[items.length, "termék"], [soon.length, `${warnDays} napon belül lejár`], [gone.length, "lejárt"]].map(s => `<div class="stat"><b>${s[0]}</b><span>${s[1]}</span></div>`).join("") : "";
  let a = "";
  if (gone.length) a += `<div class="al bad"><h2>Lejárt: ${gone.length} termék</h2><ul>${gone.map(i => `<li>${esc(i.name)} (${huDate(i.expiresAt)})</li>`).join("")}</ul></div>`;
  if (soon.length) a += `<div class="al"><h2>Hamarosan lejár: ${soon.length} termék</h2><ul>${soon.map(i => { const d = daysLeft(i.expiresAt); return `<li>${esc(i.name)}: ${d === 0 ? "ma" : d + " nap múlva"}</li>`; }).join("")}</ul></div>`;
  $("alert").innerHTML = a;
  $("chips").innerHTML = FILTERS.map(f => `<button type="button" class="chip" data-f="${f[0]}" aria-pressed="${filter === f[0]}">${f[1]}</button>`).join("");
  if (!loaded) { $("list").innerHTML = '<p class="empty">Betöltés…</p>'; return; }
  const q = $("q").value.trim().toLowerCase();
  const shown = sorted.filter(i => (filter === "all" || status(i) === filter) && (!q || [i.name, i.note, i.place, cat(i.category)[1]].join(" ").toLowerCase().includes(q)));
  try { renderRecPanel(); } catch (e) {}
  $("list").innerHTML = items.length ? groupsHtml(shown, filter !== "all" || !!q) : '<p class="empty">Még üres a fagyasztó. Vedd fel az első terméket a „+ Új termék” gombbal.</p>';
}

function openForm(it) {
  editing = it ? it.id : null;
  $("f").hidden = false;
  $("fName").value = it?.name || ""; $("fCat").value = it?.category || "hus"; setQtyFields(it); fillPlaces(it?.place || ""); fillUnitSel(it ? unitOf(it) : "");
  $("fFrozen").value = it?.frozenAt || ymd(today());
  $("fExp").value = it?.expiresAt || addMonths($("fFrozen").value, cat($("fCat").value)[2]);
  $("fNote").value = it?.note || ""; $("fSave").textContent = it ? "Mentés" : "Hozzáadás";
  $("fExp").dataset.auto = it ? "0" : "1"; hint(); $("fName").focus();
}
function hint() { $("fHint").textContent = `Javasolt eltarthatóság: kb. ${cat($("fCat").value)[2]} hónap a fagyasztástól. A lejárat átírható.`; }
function autoExp() { if ($("fExp").dataset.auto === "1") $("fExp").value = addMonths($("fFrozen").value || ymd(today()), cat($("fCat").value)[2]); hint(); }
$("fCat").addEventListener("change", autoExp); $("fFrozen").addEventListener("change", autoExp);
$("fExp").addEventListener("input", () => $("fExp").dataset.auto = "0");
$("addBtn").addEventListener("click", () => $("f").hidden ? openForm() : ($("f").hidden = true));
$("fCancel").addEventListener("click", () => { $("f").hidden = true; editing = null; });
// Beállítások felugró ablakban: × gomb, háttérre koppintás, Esc vagy a telefon Vissza gombja zárja.
function openSettings() { if (!$("setModal").hidden) return; $("setModal").hidden = false; document.body.classList.add("noscroll"); history.pushState({ fzModal: 1 }, ""); $("setClose").focus(); }
function closeSettings(fromPop) { if ($("setModal").hidden) return; $("setModal").hidden = true; document.body.classList.remove("noscroll"); if (!fromPop && history.state?.fzModal) history.back(); }
$("setBtn").addEventListener("click", openSettings);
$("setClose").addEventListener("click", () => closeSettings());
$("setModal").addEventListener("click", e => { if (e.target === $("setModal")) closeSettings(); });
addEventListener("keydown", e => { if (e.key === "Escape") closeSettings(); });
addEventListener("popstate", () => closeSettings(true));
$("sDays").addEventListener("change", () => {
  const v = Math.min(60, Math.max(1, Number($("sDays").value) || 7));
  setDoc(H("settings", "main"), { warnDays: v }, { merge: true }).catch(() => toast("Nem sikerült menteni."));
});
$("q").addEventListener("input", render);
$("chips").addEventListener("click", e => { const b = e.target.closest("[data-f]"); if (b) { filter = b.dataset.f; render(); } });

$("f").addEventListener("submit", e => {
  e.preventDefault();
  const name = $("fName").value.trim(); if (!name || !user) return;
  const old = editing ? items.find(i => i.id === editing) : null;
  const it = { name, category: $("fCat").value, ...readQty(old), unit: $("fUnit").value, place: $("fPlace").value, frozenAt: $("fFrozen").value, expiresAt: $("fExp").value, note: $("fNote").value.trim(),
    createdAt: old?.createdAt || Date.now(), updatedAt: Date.now(), addedBy: old?.addedBy || user.uid, addedByName: old?.addedByName || (user.displayName || "").split(" ")[0] };
  const id = editing || uid();
  // Offline is működik: a Firestore sorba állítja, és netkapcsolatkor feltölti.
  setDoc(H("items", id), it).catch(() => toast("Nem sikerült menteni."));
  $("f").hidden = true; editing = null; toast(old ? "Módosítva." : "Hozzáadva: " + name);
});

$("list").addEventListener("click", e => {
  const b = e.target.closest("[data-a]"); if (!b) return;
  const it = items.find(i => i.id === b.closest("li").dataset.id); if (!it) return;
  if (b.dataset.a === "edit") { openForm(it); window.scrollTo({ top: 0, behavior: "smooth" }); }
  if (b.dataset.a === "used") { deleteDoc(H("items", it.id)).catch(() => toast("Nem sikerült törölni.")); undoData = it; toast(it.name + " törölve.", true); }
});
$("tUndo").addEventListener("click", () => {
  if (!undoData) return; const { id, ...d } = undoData; undoData = null;
  setDoc(H("items", id), d).then(() => toast("Visszaállítva.")).catch(() => toast("Nem sikerült visszaállítani."));
});
function toast(m, undo) { $("tMsg").textContent = m; $("tUndo").hidden = !undo; $("toast").style.display = "flex"; clearTimeout(undoT); undoT = setTimeout(() => { $("toast").style.display = "none"; if (undo) undoData = null; }, 6000); }

const savePlacesImpl = list => setDoc(H("settings", "main"), { places: list }, { merge: true });
const saveUnitsImpl = list => setDoc(H("settings", "main"), { units: list }, { merge: true });
const catKeyOf = i => cat(i.category)[0], catLabelOf = i => cat(i.category)[1];
// ---------- Mennyiség egységek és helyek ----------
const UNITS=['kg','dkg','g','db','csomag','doboz','zacskó','adag','liter'];
const DEFAULT_PLACES=['Felső fiók','Középső fiók','Alsó fiók'];
let places=null,placesLoaded=false,oldQtyRaw='';
const getPlaces=()=>places??DEFAULT_PLACES;
function fillUnits(extra){$('fQtyU').innerHTML=[...UNITS,...(extra&&!UNITS.includes(extra)?[extra]:[])].map(u=>`<option value="${esc(u)}">${esc(u)}</option>`).join('')}
function fillPlaces(cur){const ps=[...getPlaces()];if(cur&&!ps.includes(cur))ps.push(cur);$('fPlace').innerHTML='<option value="">Nincs megadva</option>'+ps.map(p=>`<option value="${esc(p)}">${esc(p)}</option>`).join('');$('fPlace').value=cur||''}
function renderPlaces(){$('placeList').innerHTML=getPlaces().length?getPlaces().map((p,i)=>`<li>${esc(p)}<button type="button" data-i="${i}" aria-label="${esc(p)} törlése">×</button></li>`).join(''):'<li class="none">Még nincs hely megadva.</li>';if(!$('f').hidden)fillPlaces($('fPlace').value)}
function parseQty(it){
  oldQtyRaw='';
  if(!it)return['','kg'];
  if(it.qtyUnit)return[it.qtyNum??'',it.qtyUnit];
  const m=/^\s*([\d]+(?:[.,]\d+)?)\s*(.*)$/.exec(it.qty||'');
  if(m){const u=m[2].trim().toLowerCase()||'db';return[m[1].replace(',','.'),u]}
  oldQtyRaw=it.qty||'';return['','kg'];
}
function readQty(old){
  const n=$('fQtyN').value.trim(),u=$('fQtyU').value;
  if(n)return{qty:n.replace('.',',')+' '+u,qtyNum:Number(n),qtyUnit:u};
  return{qty:oldQtyRaw||'',qtyNum:null,qtyUnit:null};
}
function setQtyFields(it){const[n,u]=parseQty(it);fillUnits(u);$('fQtyN').value=n;$('fQtyU').value=u;$('fQtyHint').textContent=oldQtyRaw?'Korábban megadva: '+oldQtyRaw:''}
async function changePlaces(list){
  if(!placesLoaded){toast('Még töltődik a helyek listája, próbáld újra.');return}
  try{await savePlacesImpl(list);places=list;renderPlaces()}catch(e){toast('Nem sikerült menteni a helyeket.')}
}
$('addPlace').addEventListener('click',()=>{const v=$('newPlace').value.trim();if(!v)return;if(getPlaces().includes(v)){toast('Ez a hely már szerepel.');return}$('newPlace').value='';changePlaces([...getPlaces(),v])});
$('newPlace').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('addPlace').click()}});
$('placeList').addEventListener('click',e=>{const b=e.target.closest('[data-i]');if(!b)return;const l=[...getPlaces()];l.splice(Number(b.dataset.i),1);changePlaces(l)});
function applyPlacesDoc(data){const p=data?.places;places=Array.isArray(p)?p.filter(x=>typeof x==='string'&&x.trim()).slice(0,40):null;placesLoaded=true;renderPlaces()}
fillUnits();renderPlaces();
// ---------- Receptötletek: ingyenes keresőlinkek ----------
function recCandidates(){const ok=[...items].filter(i=>daysLeft(i.expiresAt)>=0).sort((a,b)=>a.expiresAt<b.expiresAt?-1:1);const soon=ok.filter(i=>status(i)==='soon');return(soon.length?soon:ok).slice(0,8)}
function recLinksHtml(list){return list.length?'<div class="reclinks">'+list.map(i=>`<a href="https://www.google.com/search?q=${encodeURIComponent(i.name+' recept')}" target="_blank" rel="noopener">${esc(i.name)} recept</a>`).join('')+'</div>':'<p class="hint">Nincs még termék, amihez receptet kereshetnék.</p>'}
const norm=s=>String(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
// Receptpárosítás. Kulcsszó: a termék nevében szerepel (rövid szónál csak egész szóként).
// Ha a névben konkrét állat vagy húsrész van (pl. csirke + mell), olyan receptet nem ajánl,
// amely kifejezetten más állathoz vagy részhez való (pl. combos recept a mellhez).
const SPECIES={csirke:['csirke','csirkes'],pulyka:['pulyka'],kacsa:['kacsa'],liba:['liba'],sertes:['sertes','diszno','malac'],marha:['marha','borju'],barany:['barany','birka'],nyul:['nyul'],vad:[/\bvad/,'szarvas',/\boz\b/]};
const PARTS={mell:['mell'],comb:['comb'],szarny:['szarny'],daralt:['daralt','fasirt'],maj:[/maj\b/],karaj:['karaj'],tarja:['tarja'],oldalas:['oldalas'],lapocka:['lapocka'],labszar:['labszar'],szuz:['szuz'],far:['farhat']};
const tagsOf=(text,map)=>Object.keys(map).filter(k=>map[k].some(w=>typeof w==='string'?text.includes(w):w.test(text)));
const kwHit=(n,toks,k)=>k.length>=5?n.includes(k):toks.includes(k)||toks.some(t=>t.startsWith(k)&&t.length<=k.length+2);
function recipeFits(r,i){
  const n=norm(i.name),toks=n.split(/[^a-z0-9]+/).filter(Boolean),rk=r.kw.map(norm);
  const hit=rk.filter(k=>kwHit(n,toks,k));
  const rs=tagsOf(rk.join(' '),SPECIES),rp=tagsOf(rk.join(' '),PARTS),is=tagsOf(n,SPECIES),ip=tagsOf(n,PARTS);
  if(is.length&&rs.length&&!is.some(x=>rs.includes(x)))return 0;
  if(ip.length&&rp.length&&!ip.some(x=>rp.includes(x)))return 0;
  if(!hit.length)return 0;
  return 3+(ip.some(x=>rp.includes(x))?2:0)+(is.some(x=>rs.includes(x))?1:0);
}
function matchRecipes(list){
  const R=Array.isArray(self.FZ_RECIPES)?self.FZ_RECIPES:[];
  const score=()=>R.map(r=>{let sc=0;const used=[];list.forEach((i,idx)=>{const w=1+(list.length-idx)*0.1;
    const f=recipeFits(r,i);if(f){sc+=f*w;used.push(i.name)}});
    return{r,sc,used}}).filter(x=>x.sc>0).sort((a,b)=>b.sc-a.sc||a.r.t.localeCompare(b.r.t,'hu'));
  let m=score();
  // Ha név szerint semmi sem illik: a termék kategóriájának saját receptjei (az "Egyéb" kategóriánál nem).
  if(!m.length)m=R.map(r=>{const used=list.filter(i=>{const k=cat(i.category)[0];return k!=='egyeb'&&r.cat[0]===k&&!recipeConflict(r,i)}).map(i=>i.name);return{r,sc:used.length,used}}).filter(x=>x.sc>0).sort((a,b)=>b.sc-a.sc);
  // Minden lejáró termékhez jusson legalább egy recept, utána a legjobb pontszámúak.
  const cap=Math.min(6,Math.max(4,list.length)),out=[];
  list.forEach(i=>{const x=m.find(x=>x.used.includes(i.name)&&!out.includes(x));if(x&&out.length<cap)out.push(x)});
  m.forEach(x=>{if(out.length<cap&&!out.includes(x))out.push(x)});
  return out;
}
function recipeConflict(r,i){const n=norm(i.name),rk=norm(r.kw.join(' '));const rs=tagsOf(rk,SPECIES),rp=tagsOf(rk,PARTS),is=tagsOf(n,SPECIES),ip=tagsOf(n,PARTS);
  return (is.length&&rs.length&&!is.some(x=>rs.includes(x)))||(ip.length&&rp.length&&!ip.some(x=>rp.includes(x)));}
function renderRecPanel(){
  const l=recCandidates();updRecCnt();if(!l.length){$('recOut').innerHTML='<p class="hint">Most nincs hamarosan lejáró termék, ezért nincs mit ajánlani.</p>';return}
  const open=new Set([...document.querySelectorAll('#recOut details[open]')].map(d=>d.dataset.t));
  const m=matchRecipes(l);
  $('recOut').innerHTML=(m.length?m.map((x,k)=>`<details class="rec" data-t="${esc(x.r.t)}"${(open.size?open.has(x.r.t):!k)?' open':''}><summary>${esc(x.r.t)}</summary><div class="rb">
<div class="tags"><span>${esc(x.r.time)}</span>${x.used.map(u=>`<span>${esc(u)}</span>`).join('')}</div>
<h3>Hozzávalók</h3><ul>${x.r.ing.map(t=>`<li>${esc(t)}</li>`).join('')}</ul>
<h3>Elkészítés</h3><ol>${x.r.st.map(t=>`<li>${esc(t)}</li>`).join('')}</ol></div></details>`).join(''):'<p class="hint">A beépített gyűjteményben nincs ehhez illő recept.</p>')
    +'<h3 class="rech">Keresés a neten</h3>'+recLinksHtml(l);
}
// ---------- Hűtők / fagyasztók (külön egységek) ----------
const DEFAULT_UNITS=['Fagyasztó'];
let units=null;
const getUnits=()=>units??DEFAULT_UNITS;
const unitOf=i=>i.unit||getUnits()[0]||'Fagyasztó';
const FRIDGE='<svg class="fr" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 9.5h14M8.5 5v2M8.5 12.5v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
function fillUnitSel(cur){const us=[...getUnits()];if(cur&&!us.includes(cur))us.push(cur);$('fUnit').innerHTML=us.map(u=>`<option value="${esc(u)}">${esc(u)}</option>`).join('');$('fUnit').value=cur||us[0]||''}
function renderUnits(){$('unitList').innerHTML=getUnits().length?getUnits().map((u,i)=>`<li>${esc(u)}<button type="button" data-u="${i}" aria-label="${esc(u)} törlése">×</button></li>`).join(''):'<li class="none">Még nincs hűtő megadva.</li>';if(!$('f').hidden)fillUnitSel($('fUnit').value);render()}
async function changeUnits(list){
  if(!placesLoaded){toast('Még töltődik a beállítás, próbáld újra.');return}
  try{await saveUnitsImpl(list);units=list;renderUnits()}catch(e){toast('Nem sikerült menteni a hűtőket.')}
}
$('addUnit').addEventListener('click',()=>{const v=$('newUnit').value.trim();if(!v)return;if(getUnits().includes(v)){toast('Ez a hűtő már szerepel.');return}$('newUnit').value='';changeUnits([...getUnits(),v])});
$('newUnit').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('addUnit').click()}});
$('unitList').addEventListener('click',e=>{const b=e.target.closest('[data-u]');if(!b)return;const l=[...getUnits()];l.splice(Number(b.dataset.u),1);changeUnits(l)});
function applyUnitsDoc(data){const u=data?.units;units=Array.isArray(u)?u.filter(x=>typeof x==='string'&&x.trim()).slice(0,20):null;renderUnits()}
function tileDays(d){return d<0?`${-d} napja lejárt`:d===0?'ma lejár':`${d} nap`}
function tileHtml(i,extra){return `<li class="tile ${status(i)} c-${esc(catKeyOf(i))}" data-id="${esc(i.id)}" tabindex="0" aria-label="${esc(i.name)} szerkesztése">
<div class="tt"><span class="days">${tileDays(daysLeft(i.expiresAt))}</span><span class="cat">${esc(catLabelOf(i))}</span></div>
<div class="nm">${esc(i.name)}</div>
<div class="meta">${[i.qty,i.place].filter(Boolean).map(esc).join(' · ')||'&nbsp;'}</div>
<div class="meta">lejár ${huDate(i.expiresAt)}</div>
<div class="ia"><button type="button" data-a="used">Elfogyott</button><button type="button" data-a="edit">Szerk.</button>${extra?extra(i):''}</div></li>`}

// --- fülek + lenyitható hűtők ---
const closedKey='fz_closed_units';
let closedUnits=(()=>{try{return new Set(JSON.parse(localStorage.getItem(closedKey)||'[]'))}catch(e){return new Set()}})();
const saveClosed=()=>{try{localStorage.setItem(closedKey,JSON.stringify([...closedUnits]))}catch(e){}};
function showTab(t){document.querySelectorAll('.tabs [data-tab]').forEach(b=>{const on=b.dataset.tab===t;b.classList.toggle('on',on);b.setAttribute('aria-selected',on)});$('tabList').hidden=t!=='list';$('tabRec').hidden=t!=='rec';}
document.querySelector('.tabs').addEventListener('click',e=>{const b=e.target.closest('[data-tab]');if(b)showTab(b.dataset.tab)});
function updRecCnt(){const c=$('recCnt');if(!c)return;const n=recCandidates().length;c.hidden=!n;c.textContent=n}
$('list').addEventListener('click',e=>{const h=e.target.closest('.gh');if(!h)return;e.stopPropagation();const g=h.closest('.grp'),u=g.dataset.unit;
  if(g.classList.toggle('closed'))closedUnits.add(u);else closedUnits.delete(u);h.setAttribute('aria-expanded',!g.classList.contains('closed'));saveClosed()},true);
$('list').addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.classList?.contains('gh')){e.preventDefault();e.target.click()}});
function groupsHtml(shown,filtering,extra){
  const names=[...getUnits()];shown.forEach(i=>{const u=unitOf(i);if(!names.includes(u))names.push(u)});
  return names.map(u=>{const its=shown.filter(i=>unitOf(i)===u);if(!its.length&&filtering)return'';
    const cl=closedUnits.has(u)&&!filtering;return `<section class="grp${cl?' closed':''}" data-unit="${esc(u)}"><h2 class="gh" tabindex="0" role="button" aria-expanded="${!cl}"><svg class="chev" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 7.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>${FRIDGE}<span>${esc(u)}</span><small>${its.length} termék</small></h2><ul class="tiles">${its.length?its.map(i=>tileHtml(i,extra)).join(''):'<li class="empty">Üres. Vegyél fel ide terméket az „+ Új termék” gombbal.</li>'}</ul></section>`}).join('')||'<p class="empty">Nincs találat.</p>';
}
$('list').addEventListener('click',e=>{if(e.target.closest('button'))return;const t=e.target.closest('.tile');if(!t)return;const it=items.find(x=>x.id===t.dataset.id);if(it){openForm(it);window.scrollTo({top:0,behavior:'smooth'})}});
$('list').addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.classList?.contains('tile'))e.target.click()});

// ---------- Telepítés ----------
let installEvt = null;
addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; $("installBox").hidden = false; });
$("installBtn").addEventListener("click", async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $("installBox").hidden = true; });
addEventListener("appinstalled", () => $("installBox").hidden = true);

// ---------- Push értesítés ----------
async function setupNotifUi() {
  const ok = swReg && "Notification" in window && await isSupported().catch(() => false);
  if (!ok) {
    const ios = /iphone|ipad/i.test(navigator.userAgent) && !matchMedia("(display-mode: standalone)").matches;
    $("notifBox").hidden = !ios;
    if (ios) { $("notifBtn").hidden = true; $("notifMsg").textContent = "iPhone-on előbb add a Főképernyőhöz (Megosztás gomb > Főképernyőhöz adás), és onnan nyisd meg."; }
    return;
  }
  if (Notification.permission === "granted") { registerToken(); return; }
  $("notifBox").hidden = Notification.permission === "denied";
}
async function registerToken(ask) {
  try {
    if (ask && (await Notification.requestPermission()) !== "granted") { $("notifMsg").textContent = "Az értesítés le van tiltva. A telefon beállításaiban engedélyezheted."; return; }
    const messaging = getMessaging(app);
    const token = await getToken(messaging, { vapidKey: CFG.vapidKey, serviceWorkerRegistration: swReg });
    if (!token) return;
    if (!hid) return;
    await setDoc(H("tokens", token), { uid: user.uid, ua: navigator.userAgent.slice(0, 200), updatedAt: Date.now() });
    $("notifBox").hidden = true;
    if (ask) toast("Értesítések bekapcsolva ezen a telefonon.");
    onMessage(messaging, p => toast((p.notification?.title || "") + ": " + (p.notification?.body || "")));
  } catch (e) { $("notifBox").hidden = false; $("notifMsg").textContent = "Nem sikerült bekapcsolni: " + (e.code || e.message); }
}
$("notifBtn").addEventListener("click", () => registerToken(true));
$("sNotif").addEventListener("click", () => registerToken(true));

setInterval(render, 36e5);
render();
