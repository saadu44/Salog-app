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
- B1 Server catalog index (`functions/catalog.js` - no Firestore in it; what Firestore is asked is handed in):
  - Listings: one live query held by the server (`products`, newest first, capped), summaries only. Nothing is read
    until the first marketplace request; the first snapshot fills the index, later ones carry only what changed.
  - Who may sell is decided INSIDE the index, so no route can forget it: a listing is in a list only if its seller's
    own record - and, for a Page's listing, the Page's - has been looked up and says "in good standing". Not looked
    up yet, or the look-up failed: not shown. The look-ups are per record, for the sellers and Pages that actually
    have listings - not a list of "everyone restricted", which only grows. Browse, search and a shop's page leave
    restricted sellers out: this closes D8.
  - Keeping that current: an admin's ban / restore / selling switch tells the index at once (same server); a version
    value those actions bump is read once a minute (one read) and when it has moved everyone is looked up again;
    everyone is looked up again every six hours regardless. No success for ten minutes: what is held is forgotten
    and the API answers 503 - never an unfiltered list.
  - `usable()` is asked before every answer; `whenReady(ms)` waits for it but never longer than `ms`.
  - Cost limits: every full read of the listings is counted - in memory, and in the database (`mayFill`) so that
    restarts cannot reset the count - and past the day's limit no new one is started (503; phones fall back). See 6.
- B2 Read API (all `auth`, rate-limited, cursor-paged, never more than 30 a page):
  `GET /api/market/browse?cursor&category&shop`, `GET /api/market/search?q&cursor`, `GET /api/market/categories`,
  `GET /api/market/seller/:id?cursor`, `GET /api/market/page/:id?cursor`, `GET /api/market/mine?cursor[&page=]`.
  - `mine` (paused and sold-out listings included) is the only route over `catalog.mine()`. The seller is the signed-in
    person, never a value from the request; for a Page the server checks that the caller is its owner or an admin.
  - 503 with `Retry-After` whenever `usable()` says no; the app keeps what it has.
  - A cursor belongs to the request it came from (category, words, shop, person) and is refused anywhere else.
  - Every page of one scroll is ordered by what the first was. The order leans towards what a person looks at, and
    that changes each time they open a listing; so the ten categories and ten shops that weigh most with them are
    fixed on the first page and travel IN the cursor (decided in `catalog.js`, not left to a route; nothing is kept on
    the server, so a restart loses nothing). Refusing a cursor whenever the interests have changed was considered and
    rejected: it would send a person back to the top every time they looked at an item. Because the cursor carries
    this, the marketplace's pages are asked for with the cursor in the request body, not in the address.
  - The people a person has blocked, or is blocked by, are left out per request.
- Review of the first part (26 November), each point confirmed in the code and closed in `catalog.js`: (1) lists only
  left out whoever a caller put on a "hidden" list - now standing lives in the index and "not looked up" is "not
  shown"; (2) `shop()` had an "everything" switch - now `mine()` is a separate function; (3) a promise that never
  settled if the first snapshot never came - now `whenReady(ms)`; (4) a cursor was accepted by any request - now bound.
  Second review, same day: (5) pages were cut holding one page, but out of a list still built whole in memory - now
  each list hands its rows over one at a time (the marketplace's order one shop at a time), and what a call looked at
  and held can be read back and is tested; (6) the order took the person's interests afresh on every page - now fixed
  on the first page and carried in the cursor.
  Third review, same day: (7) working through one shop at a time still meant collecting and sorting ALL of that shop's
  listings - 5,000 rows held for a shop of 5,000. Only a shop's best ten have a place of their own (every other
  listing of it is set back by the same full amount), so only those ten are kept in order and every other listing
  goes straight to the page: 42 rows held at most (the page and one more, the ten, the one in hand) whatever the size
  of the marketplace or of any shop in it. No shop is capped and the places are exactly the same - checked page by
  page, cursor by cursor, against the previous code (2,936 pages) and, in the tests, against the rule written the
  plain way.
- What one page costs to answer, measured on the development machine (a free Render instance is slower): 5,000
  listings - 2 to 3 ms for the marketplace's order or a search; 50,000 - about 30 ms and 15 ms; a shop's own page
  0.02 ms at either size. The work for the marketplace's order and for a search still grows with the number of
  listings (every listing of a shop that may sell is scored once per page asked for); past some tens of thousands
  that order should be worked out ahead of time rather than per request. What is HELD while doing it does not grow.
- Status of B1 + B2 (26 November): built in `functions/index.js` (MARKETPLACE CATALOG) - the index holds the newest
  5,000 listings; at most 48 full reads a day (counted in `market_state/fills_<day>`); routes `POST /api/market/browse`,
  `POST /api/market/search`, `GET /api/market/categories`, `GET /api/market/seller/:id`, `GET /api/market/page/:id`,
  `GET /api/market/mine`; the admin's `GET /api/admin/market` says how it is doing. The admin's ban / unban / selling
  switch tell it at once. No app uses these routes yet (B5), so nothing a person sees changes. Not yet shown on the
  admin page (only through the route).
- B3 Write API: `POST /api/products`, `PATCH /api/products/:id`, `POST /api/products/:id/active`, delete stays as is.
  Server validation; server time; seller name/picture from the server's records; photo addresses must be under
  `<our storage>/images/<seller uid>/`; random id; daily limit per seller.
- B4 Rules (own pull request): client create must have `createdAt` within a few minutes of `request.time`; update
  may not change `createdAt`; string and number fields have types and ceilings. The released app satisfies all of these.
- B5 App: repository reads the catalog through the read API and writes through the write API; Room is the cache;
  the grid shows the server's order; the seller's "Items" and a profile's shop are complete; a product opened by id is
  fetched when missing. The newest-N listener is no longer what the marketplace depends on.

### Phase C - after phones have updated

Done on 26 November 2026, earlier than planned: the app had no users other than its owner, who
tests it, so no phone in use could be broken by it. firestore.rules now refuses every phone
create and update of a listing; the app saves only through `POST /api/products/save`. Deleting is
unchanged. The newest-N listener stays for now (the screens read the phone's store), with older
listings read in when a screen needs them (D1).

- Rules: listings are written by the server only. Remove the newest-N listener and `product_limit`.
- Photo sizes (thumbnails), a moderation state for new sellers' first listings, listing analytics.
- If the catalog outgrows one server's memory (tens of thousands of listings): move the index to Firestore
  Enterprise text search or a search service behind the same endpoints.

### Phase D - buyer and seller features on the catalog (26 November 2026)

- Orders and filters: `sort` (best, newest, price_asc, price_desc, rating), `priceMin`/`priceMax`, `state`
  (delivered there: everywhere, or a fee for that state) on browse and search. The app asks the server whenever
  the words (after a pause in typing), the order or a filter change, and shows each page of 30 as it arrives.
- Categories: one list, `MARKET_CATEGORIES` in index.js and `MarketCategories` in the app; a test reads both.
  A listing saved before the list keeps its own category until it is changed.
- Review: a seller's listings wait for the admin (`reviewState: 'pending'`) until three are approved; a listing
  turned down goes back to wait when it is changed. Only approved listings are in any buyer's list.
- Trusted seller: 10 sales or more across their listings, and at least 3 buyers' reviews averaging 4.5 or
  better (since 27 November 2026; before, a seller nobody had rated was trusted on sales alone).
- Small photos: a 360 px copy of each listing photo uploaded from the app (`thumbUrl`); the grid uses it.
- Saved listings (`wishlists/{productId}_{uid}`, server-only): told when one gets cheaper or is back in stock.
- Delete through the server (`POST /api/products/:id/delete`): not while buyers wait for it; its photos go too.
- One listing's standing (`GET /api/market/listing/:id`): the product page says "not available" when it is hidden.
- Rules: the client may no longer create, update or delete a listing; the unused helpers are removed.

### Third review, 27 November 2026 - what was found and fixed (tests: market-audit-3)

- Search: one wrong letter ("samsong", "iphnoe") found nothing. Now, when nothing is found as typed, the
  search is made a second time taking each word of 5 letters or more, with no digit in it, to mean the
  word one typing slip from it (one letter changed, added or left out, or two side by side swapped), at
  0.6 of a match as typed. Only then: what was typed right is never mixed with guesses ("shirt" never
  brings "short"), and a word with a digit names a model or a size ("a15" is not "a14"). The answer
  says `near: true` and `meant` (what each word was taken to mean); the app shows "Showing results for
  ...", and the person's interests learn the word meant, not the typo. A later page is the same kind of
  search (its cursor carries `z: 1`). Cost: a second pass over the index, only for a search that found
  nothing (about 15-20 ms for 5,000 listings of 60 words each, measured).
- Search: words that mean the same. A word, or a phrase the dictionary has, is found by another of the same
  meaning, in English and in Hausa: "tv" finds "Television", "takalmin maza" finds "Men's leather shoes",
  "ac" finds "Hisense air conditioner" (`SAME_WORDS` in catalog.js), at 0.9 of a match as typed. Some words
  find more particular things too, which do not find them back: "shoes" finds "Sneakers" (`ALSO_FINDS`).
  A Hausa word with its linker (-n, -r) is the word itself; Hausa's hooked letters (ɓ ɗ ƙ ƴ) are read as
  b d k y; a word of one or two letters is found as a whole word only ("ac" no longer finds
  "Accessories"); a typo of a dictionary word finds what that word finds ("talabijn"). The admin adds
  lines of their own on the admin page (Content -> Search words): `admin_private/search_words`, read
  by the server on the first search and at most every 5 minutes, at once on saving. Words whose meaning
  in a market is not clear are left out on purpose ("mai", "pants", "kofi", "bike").
- `functions/test/mocked/server-loads.test.js`: loads index.js whole, as the server starts, with every
  package stood in for. It caught two admin routes registered above the line that makes their request
  limit - a mistake no other test could see, which would have stopped the server from starting.
- Search order ('best'): the person's state (+4 delivered there by name, -15 never delivered there) and
  usual price in the category (up to +8) count, as in browse - not the words they like, which would
  outweigh the words typed. Carried in the cursor (`i`, prices and state only).
- Search by shop: a Page's listings were found by its owner's own name (which buyers are not shown) and
  never by the Page's name; now by the name buyers see on the listing - the Page's, or the seller's.
- A renamed Page's listings kept its old name (`pageName`), which orders, their notifications and the
  search take from the listing. Renaming a Page now writes the new name onto its listings; a seller who
  changes their own name or picture has the app ask `POST /api/products/restamp-seller` afterwards, which
  writes them onto that seller's listings (the profile itself is written by the phone).
- App: a product page showed only the phone's own copy of a listing - none for one opened from a
  notification, a link or the Saved list (it said "no longer available" after 8 seconds), and an old
  price for one held from before. It now reads the listing once as Firestore has it on opening.
- App: the phone's own search (offline, or while the server's answer is on its way) looked for the
  whole text in one piece, so most searches of two words found nothing; now every word, anywhere in the
  listing, as the server does. "No results" is no longer said while the server's answer is on its way.

### Second review, 27 November 2026 - what was found and fixed (tests: market-audit-2)

- One price agreed in chat (for ONE item) was given to two lines of one cart - two sizes of a listing,
  one of each - and paying marked it used once. Now the second line pays the list price, and a paid
  cart that still has one agreement on two lines is refunded.
- A cart (one seller, one parcel, one address) paid every line's delivery fee. Now the dearest line's
  fee, once - as buying several of one listing always did - shared across the lines by price. Each line
  keeps its own fee (`ownDeliveryFeeNgn` on the order), so when the seller removes lines before
  accepting, the parcel left costs its own dearest fee and the rest of the delivery goes back. The app's
  cart and "Review order" use the same rule (`keptOrderTotalNgn`).
- Delivery fees: a name checkout does not know ("Kano State") is refused when a listing is saved (it was
  never charged; the listing went everywhere at its one fee). The index reads fees with checkout's own
  `parseDeliveryZones`, and a GIG Logistics listing counts as delivered everywhere.
- `users/{uid}/interest_profile`: written by the server only (the app only read it). Its `bought` list
  feeds the "bought together" counts every buyer sees.
- Trusted seller needs 3 reviews or more (above).
- The admin's delete: refused while any order holds the listing (`activeOrderCount`; an order names only
  its first item), and it removes the wish-lists and stored photos too.
- Keeping a listing (heart): one read for "already kept?" and a count, not every wish-list document.
- A new listing's review: approved listings are counted over all of a seller's listings, not any 12.
- App: the quantity picker stops at 100 (the most one order line may hold); an empty grid with filters on
  says "No results", not "No products yet"; "delivered to my state" on the phone counts GIGL listings.

### Review of 26 November 2026 (evening) - what was found and fixed

- A listing waiting for the admin, or turned down, could be bought by anyone with its link: both
  checkout routes and the payment handler looked at `isActive` only. Now `listingOffSale()` is the one
  test (checkout refuses, a payment is refunded, the share page and the sitemap leave it out).
- "Price dropped" for N1 off, again and again: now at least 3% cheaper, and one person hears each kind
  of news about one listing at most once a day. A listing back in stock because an order was cancelled
  before it shipped now tells the people who keep it too. Nothing is said about a listing nobody may buy.
- A cart order's items after the first could never be reviewed (server and app looked at the order's
  first `productId` only).
- Search: a word asked for in the plural finds the singular ("phones" -> "Phone").
- The public web pages: `/browse` read Firestore with `offset()` (billed for every listing skipped: page
  400 was ~9,600 reads, for any crawler) and showed banned sellers' and unapproved listings; the sitemap
  read up to 7,000 documents on every request. Both now come from the index (`catalog.newest`), and
  the sitemap is built at most once an hour.
- Not done, on purpose: the index holds the newest `CATALOG_MOST` (5,000) listings. The plan spoke of
  "a hundred thousand"; past a few thousand, filling it on every restart (Render free spins down after
  15 minutes) costs that many reads each time. Raising it is a decision of cost (an always-on server,
  or a search service - section 3), not code.
- App: the category pills come from the server (every listing buyers may see); the other screens hide
  what the server's list leaves out only when that list is whole (it stops at 20 pages); coming back
  to the marketplace within a minute does not ask for the whole list again.

### Phase E - an order made for the person (26 November 2026)

What the marketplace's own order ("best") now learns and uses, beyond categories and shops:

| Learned from | Kept in the interest profile | Counts in the order |
|---|---|---|
| a listing opened (PRODUCT_VIEW), Buy tapped, saved (SAVE, server), bought (PURCHASE, server) | `productWords` (its title's words), `productPrices` (log10 price per category), `recent` | +0.4 per word weight (at most +24); up to +8 near the usual price |
| a search's first page (SEARCH_HIT, server) | its words; the categories of what it found | as above |
| a purchase | `bought`, `state` (where it was delivered) | -15 if not delivered to that state, +4 if delivered there by name |
| purchases one after another (`co_buys/{id}`, server-only) | - | "bought together" with what they looked at / bought lately: up to +20; leads "similar" |
| "Not interested" on a card (NOT_FOR_ME, server) | `hidden` (300 at most) | in none of their lists; a little against its category, seller, words |

Facts about a listing come from the index in memory (no read), not from what the phone says. A phone
can no longer send PURCHASE (or SAVE, NOT_FOR_ME, SEARCH_HIT) through POST /api/signals. All of it
fades with the rest of the profile (half-life 14 days). The cursor carries it, so a scroll keeps one
order; its limit is 4000 characters (the fullest is about 3,500).

## 5. Risks

- The app's screens cannot be built locally; CI is the only real build. Each phase keeps the old path working so a
  mistake in the new one cannot stop buying or selling.
- The in-memory index costs reads when the server starts (one per listing) and memory (about 0.3 KB a listing).
- Tightened rules are the one change here that can break released apps; that is why B4 is separate and tested
  against both rule sets, and why Phase C waits for `min_version_code`.
- Search is a simple word index: whole words and beginnings of words, plurals, and since 27 November 2026
  words of the same meaning from a list (built in, and the admin's) and one typing slip when nothing else is
  found. It knows no meaning beyond its list. It is behind an endpoint so it can be replaced.

## 6. What the catalog costs in Firestore reads (documentation read 26 November 2026)

Firebase's billing page says of listeners: "you are charged for a read each time a document in the result set is added
or updated"; and where offline persistence is disabled - a server has none - the documents are charged "as if you had
issued a brand-new query whenever the listener disconnects and reconnects."
https://firebase.google.com/docs/firestore/pricing (the page was read through a tool that returns short excerpts).
Render's page on free services: "Render spins down a Free web service that goes 15 minutes without receiving any
inbound traffic" and "Render might restart a Free web service at any time." https://render.com/docs/free

So, with N listings, and D sellers and G Pages among them:

- each full read - the first marketplace request after the server starts, a re-attach after a failure and, by the
  billing page, any reconnect of the listener - costs N reads, then D + G for the look-ups;
- each listing that changes: 1 read; each minute the server is awake with the catalog in use: 1 read (the version);
- every six hours awake: D + G.

The number that matters is N x (full reads in a day). N is on the admin panel's home page ("Products"). Examples:
500 listings x 40 full reads = 20,000 reads a day; 20,000 listings x 40 = 800,000 a day. At that size the index
should be built from a few summary documents the server keeps up to date instead (a start then costs about N/500
reads) - possible once the server is the only writer of listings (Phase C). Until then the day's limit on full reads
is what stops a server that keeps restarting from running up a bill.

Not known from here: how often Firestore really drops and re-establishes a server's listener, and how many listings
there are. Both are counted once this runs (`counted`), and shown to the admin.
