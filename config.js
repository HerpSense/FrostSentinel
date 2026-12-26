// Firebase beállítások. A Firebase konzolban: Projekt beállítások > Általános > "Saját alkalmazások" > Web app > SDK config.
// Ezek az értékek nem titkosak, nyugodtan lehetnek nyilvános repóban. A védelmet a firestore.rules adja.
self.FZ_CONFIG = {
  firebase: {
    apiKey: "AIzaSyC15uphyAvmDnI33rncM-DV2OTljzVL87g",
    authDomain: "frostsentinel-536b6.firebaseapp.com",
    projectId: "frostsentinel-536b6",
    storageBucket: "frostsentinel-536b6.firebasestorage.app",
    messagingSenderId: "868891485055",
    appId: "1:868891485055:web:4793c0c2142a705d54304a"
  },
  // Cloud Messaging > Web Push certificates > Key pair (publikus kulcs)
  vapidKey: "BAh5c4SOeySg9qkO0FTrBqtyT5G2P2TTIUaMDPjZ_vZDrdu9N2oxMZKKenmCnl5T5EM5mkuuEv8jYZKD7fanLog"
};
