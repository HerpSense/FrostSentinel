// Napi ellenőrzés háztartásonként: megnézi a lejáró termékeket, és push értesítést küld
// a háztartás tagjainak telefonjaira. Más háztartás termékeiről senki nem kap értesítést.
// Futtatás: GitHub Actions (lásd .github/workflows/daily-check.yml). Kell hozzá: FIREBASE_SERVICE_ACCOUNT titok.
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";

const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || "{}");
if (!sa.project_id) { console.error("Hiányzik a FIREBASE_SERVICE_ACCOUNT titok."); process.exit(1); }
initializeApp({ credential: cert(sa) });
const db = getFirestore();
const APP_URL = process.env.APP_URL || "";
const forceSummary = process.env.FORCE === "1";

// Mai nap Budapest szerint
const todayStr = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Budapest", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const dayNum = s => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
const left = s => Math.round(dayNum(s) - dayNum(todayStr));
const txt = i => { const d = left(i.expiresAt); return `${i.name} (${d === 0 ? "ma" : d + " nap"})`; };
const dead = c => c.includes("registration-token-not-registered") || c.includes("invalid-registration-token") || c.includes("invalid-argument");

let sent = 0, failed = 0, houses = 0;
for (const h of (await db.collection("households").get()).docs) {
  const hd = h.data(), members = new Set(hd.members || []);
  if (!members.size) continue;
  const ref = h.ref;
  const settings = (await ref.collection("settings").doc("main").get()).data() || {};
  const warn = Number(settings.warnDays) >= 1 ? Number(settings.warnDays) : 7;
  const remindOn = new Set([warn, 3, 1, 0]);

  const items = (await ref.collection("items").get()).docs.map(d => d.data()).filter(i => i.name && typeof i.expiresAt === "string");
  const due = items.filter(i => remindOn.has(left(i.expiresAt))).sort((a, b) => left(a.expiresAt) - left(b.expiresAt));
  const expired = items.filter(i => left(i.expiresAt) < 0);
  if (!due.length && !(forceSummary && items.length)) continue;

  // Csak a jelenlegi tagok telefonjai. A kilépett tagok tokenjeit töröljük.
  const tokDocs = (await ref.collection("tokens").get()).docs;
  await Promise.all(tokDocs.filter(t => !members.has(t.data().uid)).map(t => t.ref.delete()));
  const toks = tokDocs.filter(t => members.has(t.data().uid));
  if (!toks.length) continue;

  let body = due.length ? "Lejár: " + due.slice(0, 5).map(txt).join(", ") + (due.length > 5 ? ` és még ${due.length - 5}` : "") : `${items.length} termék van a fagyasztóban.`;
  if (expired.length) body += `. Már lejárt: ${expired.length} termék.`;

  const res = await getMessaging().sendEachForMulticast({
    tokens: toks.map(t => t.id),
    webpush: {
      notification: { title: "FrostSentinel" + (hd.name ? " · " + hd.name : ""), body, icon: APP_URL + "icons/icon-192.png", badge: APP_URL + "icons/badge-96.png", tag: "fagyaszto-napi", renotify: true },
      fcmOptions: APP_URL ? { link: APP_URL } : undefined
    }
  });
  houses++; sent += res.successCount; failed += res.failureCount;
  // Elavult tokenek törlése
  await Promise.all(res.responses.map((r, i) => dead(r.error?.code || "") ? toks[i].ref.delete() : null));
}
console.log(houses ? `Háztartások: ${houses}, elküldve: ${sent}, hiba: ${failed}` : "Ma nincs mit jelezni.");
