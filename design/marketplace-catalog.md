# Marketplace catalog: how listings are made, stored and found

Status: design, 26 November 2026. Work branch: `feat/marketplace-catalog-nov26`.
Nothing here is live until it is merged; every phase is its own pull request and needs the owner's approval to merge.
(This file is deliberately NOT under `docs/` - that folder is the public website.)

## 1. What exists today (read from the code on main, 45fe711)

A listing is one Firestore document, `products/prod_<phone clock in ms>`.

- **Create / edit:** the phone writes the document itself (`FirestoreSyncHelper.syncProductToFirestore`, `set(merge)`).
  `firestore.rules` checks who is writing (signed in, selling not disabled, creation not paused, `sellerId` is the
  writer or the Page's owner) and that the four server-kept counters are untouched. It does not look at anything else.
- **Browse:** every phone keeps a live listener on `products orderBy createdAt desc limit N` (N = `product_limit`,
  20..500, default 300) and mirrors those N documents into Room. Every screen reads Room: the marketplace grid,
  search, category pills, a profile's shop, the seller's own "Items" list, "similar items", a product opened by id.
- **Ranking:** `GET /api/feed/products` scores up to 40 ids for the person; the phone puts those first.

### Defects (all confirmed by reading; none depends on live data)

| # | Defect | Where |
|---|---|---|
| D1 | Only the newest N listings exist on any phone. An older listing leaves the listener's window, arrives as `REMOVED`, and is deleted from Room - it vanishes from the grid, search, the seller's shop and the seller's own "Items" list (it can no longer be edited, restocked, paused or deleted in the app). It is still in Firestore. Hard ceiling: 500 listings. | `FirestoreSyncHelper.kt` 198-229; `SellerDashboardScreen.kt` 115; `ProfileScreen.kt` 262; `SalogRepository.getProductById` |
| D2 | The server's ranked feed and "similar items" take their candidates with `limit(300)` and no order. Firestore then orders by document id; ids are `prod_<ms>`, so that is the OLDEST 300 - the opposite end from what phones hold. Sellers who are banned or have selling disabled are not left out. | `functions/index.js` `feedCandidates('products')` |
| D3 | The admin's product list is the first 100 by id = the oldest 100. Newer listings cannot be seen or moderated there. | `GET /api/admin/products` |
| D4 | A Page admin who is not the Page's owner cannot create or edit the Page's listing: `addProduct` correctly sets `sellerId` to the owner, then `syncProductToFirestore(product, callerUid)` refuses because `callerUid != sellerId`. The rules allow it. | `SalogRepository.kt` 1959/1968/2064; `FirestoreSyncHelper.kt` 791 |
| D5 | The phone decides everything in the document. `createdAt` is the phone's clock (a wrong clock hides a new listing; a modified client can date a listing into the future and stay on top for everyone). Nothing limits sizes or types, and `sellerName` / `sellerAvatar` / `pageName` / image addresses are whatever the client sends. Payment is not affected (the server reads price and stock itself, and `sellerId` cannot be changed). | `firestore.rules` `match /products` |
| D6 | Ids: two listings made in the same millisecond collide (the second is refused by the rules). Sequential ids are also what Firestore's best practices say not to use. | `ProductUploadDialog.kt` 1036; `SellerDashboardScreen.kt` 2100 |
| D7 | Dead code that reads, and that rewrites, the whole collection (`fetchProductsFromFirestore`, `pushAllLocalProductsToFirestore`) - no callers. | `FirestoreSyncHelper.kt` 842, 893 |
| D8 | A banned or selling-disabled seller's listings stay in every phone's grid and search. The phone reads `products` itself and nothing there looks at the seller's standing; banning a person does not touch their listings. Checkout does refuse to open the order, so nothing can be bought - but the listings are still shown. (Found 26 November 2026 while checking a review finding on Phase A.) | `ProductDao.getAllProducts` (`isActive = 1` only); `setBan` in `functions/index.js` |

## 2. What the platform's own documentation says (read 26 November 2026)

- Default order: "By default, a query retrieves all documents that satisfy the query in ascending order by document ID."
  https://firebase.google.com/docs/firestore/query-data/order-limit-data
- Ids: "Do not use monotonically increasing document IDs" ... "Such sequential IDs can lead to hotspots that impact latency."
  Paging: "Do not use offsets. Instead, use cursors." https://firebase.google.com/docs/firestore/best-practices
- Text search: Firestore now has text search, but "Text search requires a Firestore Enterprise edition database."
  https://firebase.google.com/docs/firestore/solutions/search - this project is not assumed to be on that edition,
  so search is put behind a server endpoint whose insides can be replaced later (Enterprise text search, or a search
  service) without touching the app.
- Rules can validate data (types, sizes, `request.time`): https://firebase.google.com/docs/rules/data-validation

(Only the first 100,000 characters of each page were read.)

## 3. Target: the server is the catalog; the phone is a cache

What large marketplaces have in common, reduced to what this stack (Firestore + one Node server + Android) can carry:

1. **Listings are written through the server.** It validates (lengths, price range, stock, category, delivery,
   that every photo is one this seller uploaded to our own storage), stamps server time, takes the seller's name and
   picture from the seller's own record, and makes the id (random). The phone never decides those.
2. **The catalog is read through the server, a page at a time, with a cursor.** No phone holds "all" listings.
   Browse (optionally by category / shop type), search, a seller's storefront, "similar", and the person's own
   listings are separate requests; each returns ids in the server's order plus the summaries the grid needs.
3. **One catalog index, kept by the server**, instead of one copy per phone: the server keeps an in-memory index of
   listing summaries (id, title words, category, price, stock, seller, rating, sold, createdAt, active) and keeps
   it fresh. Ranking, filters and search run on it. Firestore stays the source of truth; the index is rebuilt from
   it on start and can always be thrown away.
4. **The phone caches what it was shown** (Room), so screens stay fast and work briefly offline, and reads a single
   listing by id when it does not have it.
5. **Moderation and limits:** the admin list is newest-first, paged and searchable; a seller has a daily listing
   limit; banned / selling-disabled sellers drop out of browse and search at once.

### Compatibility (the hard part)

Phones already installed write listings straight to Firestore and read the newest-N window. They must keep working
until they update. So:

- Phase A and B do not take anything away from old phones: the direct write path and the newest-N read keep working.
- The rules are tightened only in ways the released app already satisfies (see Phase B4), and only in a pull request
  of their own, with the emulator tests run against both the live rules and the new ones.
- Client writes are switched off in the rules (Phase C) only after the admin has raised `min_version_code`
  so that every phone is on a build that writes through the server.

## 4. Phases

### Phase A - defects with a small, safe fix (server + app, no rules change)
- A1 `feedCandidates('products')`: newest first (`orderBy('createdAt','desc')`), the newest 500. "Similar" uses the
  same pool. Left out of it: the listings checkout would refuse because of who is selling - the seller is banned or
  has selling switched off, or it is a Page's listing and the Page's owner is banned. Every candidate's seller and
  Page is looked up by its own record, so the check is complete however many restricted accounts there are (the
  first version read two lists of at most 300 and treated a failed read as "nobody" - found in review). If the
  records cannot be read the request fails: nothing unchecked is offered and no older list is brought back.
  This filters what the SERVER picks ("picked for you", "similar"). It does not close D8 - the phone's own grid -
  which needs browse and search to come from the server (Phase B).
- A2 `GET /api/admin/products`: newest first, cursor paging (`?after=`), `?q=` (title / id / seller), shows active and stock.
- A3 App: a Page owner OR admin may write a Page's listing (the ownership check takes the Page into account).
- A4 App: new ids are `prod_<ms>_<8 random>` (still sorts by time for old readers; no collisions).
- A5 App: remove the two dead whole-collection functions.
- Tests: server (ordering, banned sellers, admin paging/search); app unit tests for the ownership decision and ids.

### Phase B - the catalog
- B1 Server catalog index: load on start, refresh incrementally (documents changed since the last look, plus a full
  reconcile on a slow timer for deletions and for writes by old phones); summaries only. It also holds who may not
  sell (restricted sellers, Pages of banned owners) - complete, never a capped list, and an answer is refused rather
  than given unfiltered when that cannot be known. Browse, search and a shop's page leave them out: this closes D8.
- B2 Read API (all `auth`, rate-limited, cursor-paged, never more than 30 a page):
  `GET /api/market/browse?cursor&category&shop`, `GET /api/market/search?q&cursor`,
  `GET /api/market/categories`, `GET /api/market/seller/:id?cursor`, `GET /api/market/mine?page=` (own, paused included).
- B3 Write API: `POST /api/products`, `PATCH /api/products/:id`, `POST /api/products/:id/active`, delete stays as is.
  Server validation; server time; seller name/picture from the server's records; photo addresses must be under
  `<our storage>/images/<seller uid>/`; random id; daily limit per seller.
- B4 Rules (own pull request): client create must have `createdAt` within a few minutes of `request.time`; update
  may not change `createdAt`; string and number fields have types and ceilings. The released app satisfies all of these.
- B5 App: repository reads the catalog through the read API and writes through the write API; Room is the cache;
  the grid shows the server's order; the seller's "Items" and a profile's shop are complete; a product opened by id is
  fetched when missing. The newest-N listener is no longer what the marketplace depends on.

### Phase C - after phones have updated
- Rules: listings are written by the server only. Remove the newest-N listener and `product_limit`.
- Photo sizes (thumbnails), a moderation state for new sellers' first listings, listing analytics.
- If the catalog outgrows one server's memory (tens of thousands of listings): move the index to Firestore
  Enterprise text search or a search service behind the same endpoints.

## 5. Risks

- The app's screens cannot be built locally; CI is the only real build. Each phase keeps the old path working so a
  mistake in the new one cannot stop buying or selling.
- The in-memory index costs reads when the server starts (one per listing) and memory (about 0.3 KB a listing).
- Tightened rules are the one change here that can break released apps; that is why B4 is separate and tested
  against both rule sets, and why Phase C waits for `min_version_code`.
- Search quality of a simple word index is basic (no spelling correction). It is behind an endpoint so it can be replaced.
