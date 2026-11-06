# JAGORA — Salog (mataki mataki)

## 1. Render (server)
Environment variables:
- PAYSTACK_SECRET_KEY = sk_test_... (fara da test!)
- FIREBASE_SERVICE_ACCOUNT = abun da ke cikin serviceAccount JSON (a manna a Render kawai, ba a GitHub ba)
Start command: `node functions/index.js` (Root: functions, Build: npm install)
Bude https://<url-dinka>/health  -> ya nuna ok.
Tabbatar URL din = BASE_URL a app/src/main/java/com/example/data/network/BackendConfig.kt

## 2. Firebase Rules
Firebase Console > Firestore > Rules > manna firestore.rules > Publish.

## 3. Paystack
Settings > API Keys & Webhooks > Webhook URL: https://<url-dinka>/api/paystack/webhook (test mode da farko).

## 4. Admin
Ka saita admin claim da Admin SDK: setCustomUserClaims(ADMIN_UID,{admin:true}); sai ka sake login.
Ka duba email a SocialModels.kt / UserProfile.kt (isAdmin) — yana iya zama kuskure.

## 5. Gina app
Android Studio > Sync > Build. Ka gyara duk kuskuren compile idan akwai.

## 6. Gwaji (test mode)
biya -> seller ya karba -> ya tura -> buyer ya tabbatar -> gwada dispute -> gwada cire kudi.

## KADA KA SAKA a GitHub: sk_live, serviceAccount*.json, .jks, .env
