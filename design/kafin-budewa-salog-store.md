# Kafin buɗe Salog Store ga jama'a: abubuwan da mai shi zai yi

(21 Disamba 2026.) Waɗannan ayyuka ne da ke buƙatar asusunka - Render, Paystack, Google Play, Google Cloud, GitHub -
don haka ba za a iya yi daga code ba. A yi su a wannan tsari. Kada ka taɓa aika kowane maɓallin sirri (key, kalmar
sirri, fayil ɗin keystore) a hira ko a GitHub: suna zuwa a wuraren da aka faɗa a ƙasa kaɗai.

## 1. Render (server)

- Sabunta server: sabis ɗin **Salog.appN** -> **Manual Deploy** -> **Deploy latest commit**, har ya ce "Live".
- A **Environment** na wannan sabis, tabbatar da waɗannan suna nan:

| Suna | Abin da yake | Lura |
| --- | --- | --- |
| `STORE_PAYSTACK_SECRET_KEY` | Maɓallin sirri na Paystack na shagon | Fara da na gwaji (`sk_test_...`); na gaske (`sk_live_...`) sai bayan mataki na 2 |
| `STORE_OWNER_EMAILS` | Imel ɗin masu shagon (waƙafi a tsakani) | Su kaɗai ke da ikon mai shi a admin ɗin shago |
| `BREVO_API_KEY`, `STORE_MAIL_FROM` | Aika rasit da takardu ta imel | Adireshin `STORE_MAIL_FROM` dole Brevo ya tabbatar da shi |
| `STORE_APP_CHECK` | Kariyar App Check ga masu saye | Fara da `report`; `enforce` sai bayan sabon APK ya kai kowa |
| `STORE_ANDROID_CERT_SHA256` | Lambar sa hannun APK daga Play Console | Duba mataki na 3; ba sirri ba ce |

- A dashboard ɗin Paystack na shagon: **Settings -> API Keys & Webhooks** -> Webhook URL:
  `https://api.salogapp.com/api/paystack/store-webhook` (a Test Mode da a Live Mode duka).

## 2. Gwaji a waya ta gaske, da Paystack Test Mode

Da maɓallin `sk_test_` a Render, a waya ta gaske da sabon APK, a gwada kowanne, a duba admin da rasit bayan kowanne:

- [ ] Oda da biya da kati na gwaji; rasit da takardar kuɗi sun fito
- [ ] Oda da kawowa, da zuwa ɗauka
- [ ] Odar da ba a biya ba ta ƙare da kanta bayan awannin biya
- [ ] Neman bashi, amincewa a admin, saye da bashi
- [ ] Biyan bashi gaba ɗaya, da biya kaɗan (rasit ɗaya ya nuna yadda aka raba)
- [ ] Karɓar bashi a shago (admin)
- [ ] Sayarwa a shago: da biya nan take, da bashi, da ɗan kasuwa mai app
- [ ] Neman mayar da kaya, amincewa, karɓa, mayar da kuɗi
- [ ] Rufe shago a "Sarrafa app": app ya nuna nan take; sake buɗewa
- [ ] Sanarwa a saman app
- [ ] Shafin kaya a yanar gizo da maɓallin "Tura wa wani"

Sai komai ya wuce sannan a saka `sk_live_` a Render, a yi oda ɗaya na gaske mai ƙaramin kuɗi, a mayar da kuɗin.

## 3. Google Play

- Gina APK/AAB mai sa hannu na Salog Store (`com.salog.store`) da na Salog, a saka su a Play Console.
- A Play Console -> **App integrity** -> **App signing**, kwafi **SHA-256 certificate fingerprint**, ka saka a Render a
  `STORE_ANDROID_CERT_SHA256`. Bayan haka, hanyar kaya da aka tura ta WhatsApp za ta buɗe app kai tsaye.

## 4. Tsaro

- Kunna mataki na biyu (2FA) a Render, GitHub, Google (Firebase), Paystack, Brevo da Cloudflare.
- A Google Cloud Console -> **APIs & Services -> Credentials**, takaita kowane maɓallin API na Android zuwa sunan
  app ɗinsa da lambar sa hannunsa.

## 5. Ajiyar database (backup)

Bayanan kuɗi, bashi da rasit suna cikin Firestore kaɗai. A Google Cloud Console -> **Firestore -> Disaster recovery**:
- kunna **Point-in-time recovery** (komawa kowane lokaci a kwanaki 7 na baya);
- ƙirƙiri **backup schedule** na kowace rana.
Akwai ɗan kuɗi kaɗan a kai. A gwada komawa daga backup sau ɗaya don a tabbatar yana aiki.

## 6. Sharuɗɗa

Daftarin sharuɗɗan sayarwa, na bashi, da na sirri yana nan don lauya ya duba ("Salog Store: terms of sale, credit and
privacy"). Bayan lauya ya amince, sai a saka su a salogapp.com, a haɗa su a app.

## 7. Bayan buɗewa (talla)

- Google Search Console: saka `api.salogapp.com` da `salogapp.com`, miƙa sitemap ɗinsu.
- Google Business Profile na shagon zahiri.
- Google Merchant Center (kaya su fito a "Shopping").
