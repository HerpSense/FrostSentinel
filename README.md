# FrostSentinel (PWA)

Telepíthető webes app a fagyasztott termékek lejáratának követésére. Több háztartás (például a szomszédok) is használhatja egymástól függetlenül: mindenki csak a saját háztartása listáját látja. Egy háztartáson belül több telefon is ugyanazt a listát használja, a változások azonnal szinkronizálódnak. Az app offline is működik, és reggelente push értesítést küld, ha valami hamarosan lejár.

**Felépítés**
- Az app maga statikus fájlok, a GitHub Pages ingyen kiszolgálja.
- Az adatok a Firebase Firestore-ban vannak (ingyenes Spark csomag, bankkártya nem kell).
- Belépés mindenkinek a saját Google fiókjával. Belépés után létrehoz egy háztartást, vagy csatlakozik egy meglévőhöz 8 betűs meghívókóddal (pl. `ABCD-2345`). A `firestore.rules` szabályai biztosítják, hogy egy háztartás adatait csak a tagjai lássák és írják.
- Egy háztartásnak legfeljebb 10 tagja lehet. Kilépni a Beállításokban lehet, a lista a többi tagnak megmarad.
- A napi ellenőrzést a GitHub Actions futtatja reggel 8-kor (magyar idő, télen), és a Firebase Cloud Messaging küldi ki a push értesítést, háztartásonként külön, csak az adott háztartás tagjainak.
- Értesítés akkor jön, ha valami a beállított napszám (alapból 7), 3 vagy 1 nap múlva, vagy aznap jár le. Ilyenkor a már lejárt termékek számát is megírja.

## 1. Firebase beállítása (kb. 10 perc)

1. Nyisd meg a https://console.firebase.google.com oldalt, és kattints az **Add project / Projekt hozzáadása** gombra. Név például `fagyaszto`. A Google Analytics kikapcsolható.
2. **Build > Authentication > Get started > Sign-in method > Google > Enable**, majd Save.
3. **Build > Firestore Database > Create database.** Helynek válassz európait (pl. `eur3` vagy `europe-west3`), módnak a **production mode**-ot.
4. **Firestore Database > Rules:** másold be a `firestore.rules` tartalmát változtatás nélkül, és nyomd meg a **Publish** gombot. E-mail címeket nem kell beírni.
5. **Fogaskerék > Project settings > General > Your apps > Web (`</>`)**: regisztrálj egy web appot (a Hosting pipát nem kell bekapcsolni). A kapott `firebaseConfig` értékeit írd be a `config.js` fájlba.
6. **Project settings > Cloud Messaging > Web Push certificates > Generate key pair.** A kapott kulcsot írd a `config.js` fájlba `vapidKey` néven.
7. **Project settings > Service accounts > Generate new private key.** Ez letölt egy JSON fájlt. **Ez titkos!** Ne küldd el senkinek, chatbe se, csak a GitHub titkok közé kerül (lásd lent).
8. **Authentication > Settings > Authorized domains > Add domain:** `FELHASZNALONEV.github.io`.

## 2. GitHub beállítása

1. Hozz létre egy **nyilvános** repót (pl. `fagyaszto`), és töltsd fel bele ezeket a fájlokat. A repóban nincs titok és nincs adat, az adatok a Firestore-ban vannak, a szabályok védik őket. (Privát repóból a GitHub Pages csak fizetős csomaggal megy.)
2. **Settings > Pages > Build and deployment:** Source: *Deploy from a branch*, Branch: `main`, mappa: `/ (root)`. Pár perc múlva elérhető itt: `https://FELHASZNALONEV.github.io/fagyaszto/`.
3. **Settings > Secrets and variables > Actions > New repository secret:** név `FIREBASE_SERVICE_ACCOUNT`, érték a 7. lépésben letöltött JSON fájl teljes tartalma.
4. Próba: **Actions > Napi lejárat-ellenőrzés > Run workflow.** Ez akkor is küld értesítést, ha ma nem jár le semmi.

Figyelem: a GitHub 60 nap tétlenség után leállítja az ütemezett futást egy repóban. Ha nem jön értesítés, az Actions fülön egy kattintással újra bekapcsolható.

## 3. Telefonokon

1. Nyisd meg a címet **Chrome-ban** (Androidon), és lépj be a Google fiókoddal.
   - Az első családtag: **Új háztartás létrehozása**, név megadása (pl. „Kovács család”).
   - A többiek: **Csatlakozás meghívókóddal**. A kódot az első tag a **Beállítások > Meghívókód** résznél látja, a **Megosztás** gombbal el is küldheti.
   - Egy másik szomszéd ugyanígy a saját háztartását hozza létre, a ti listátokat nem látja.
2. Nyomd meg a **Telepítés** gombot, vagy a Chrome menüben: **Hozzáadás a kezdőképernyőhöz**.
3. A kezdőképernyőről nyisd meg, és nyomd meg az **Értesítések bekapcsolása** gombot.
4. iPhone-on (iOS 16.4 vagy újabb): Safariban **Megosztás > Főképernyőhöz adás**, onnan megnyitva lehet bekapcsolni az értesítést.

## Fájlok

| Fájl | Mire való |
|---|---|
| `index.html`, `style.css`, `app.js` | Az app felülete és működése |
| `config.js` | Firebase beállítások (nem titkos) |
| `sw.js` | Offline működés és háttér push |
| `manifest.webmanifest`, `icons/` | Telepíthetőség, ikonok |
| `firestore.rules` | Ki férhet hozzá az adatokhoz |
| `scripts/notify.mjs` | Napi ellenőrzés és értesítés küldés |
| `.github/workflows/daily-check.yml` | A napi futás ütemezése |

## Ingyenes keretek és adatvédelem

- A Firebase ingyenes Spark csomagja naponta 50 000 olvasást és 20 000 írást enged. Ez néhány tucat háztartásnak bőven elég. A push értesítés és a Google belépés ingyenes. A nyilvános repóban a GitHub Actions és a Pages is ingyenes.
- Az üzemeltető (aki a Firebase projektet létrehozta) a Firebase konzolban minden háztartás adatát látja. Ezt érdemes elmondani a szomszédoknak.
- Bárki, akinek Google fiókja van és ismeri az app címét, létrehozhat saját háztartást. Más háztartás adataihoz a meghívókód nélkül nem fér hozzá.

## Adatszerkezet (Firestore)

| Hely | Tartalom |
|---|---|
| `households/{id}` | név, tagok, meghívókód |
| `households/{id}/items` | a termékek |
| `households/{id}/settings/main` | figyelmeztetési napok, hűtők, helyek |
| `households/{id}/tokens` | a tagok telefonjainak értesítési azonosítói |
| `users/{uid}` | melyik háztartásban van a felhasználó |
| `invites/{kód}` | meghívókód, melyik háztartáshoz tartozik |

## Feltételezések

- Az eltarthatósági idők becslések (pl. darált hús 3 hónap, baromfi 9 hónap, zöldség 10 hónap). A lejárat felvételkor mindig átírható.
- Egy felhasználó egyszerre egy háztartás tagja lehet. Ha másikba lép át, előbb ki kell lépnie a mostaniból.
