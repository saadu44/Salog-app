# Firestore indexes

Set out on 28-29 November 2026. The list itself is `firestore.indexes.json`; it is created in the
project by `tools/deploy-firestore-indexes.js` on every push to main (a step of
`.github/workflows/deploy-firestore-rules.yml`, after the rules). That script only adds: it never
deletes or changes an index, and one made by hand in the console is left alone.

## When a query needs an index

Firestore makes an index of every single field by itself. A query needs one made for it when it

- filters on one field and orders by another (`where(a == x).orderBy(b)`), or
- is asked across every collection of one name (`collectionGroup(...)`) - then even one field needs
  its own index, and the rules need a `match /{path=**}/name/{doc}` of their own.

Several `==` filters together need none, and neither does a range and an order on the same field.

Without its index such a query is refused. Code written before the project could create indexes
avoided that by taking "any N documents" and sorting those, which is not "the newest N" once there
are more than N.

## The indexes and what asks for them

| Collection | Fields | Asked for by |
|---|---|---|
| posts | mediaType, timestamp desc | Videos pool (`videoPool`) |
| posts | authorId, timestamp desc | a person's posts (`GET /api/users/:id/posts`) |
| posts | pageId, timestamp desc | a Page's posts (`GET /api/pages/:id/posts`; the app's fallback) |
| orders | buyerId, createdAt desc | app: live listener (newest 100), reviewable orders |
| orders | sellerId, createdAt desc | app: live listener (newest 100) |
| orders | pageId, createdAt desc | not asked for yet (a Page's orders) |
| orders | escrowStatus, createdAt desc | admin: orders by state |
| products | sellerId, createdAt desc | seller's video results |
| products | reviewState, createdAt asc | admin: listings waiting |
| payout_requests | status, requestedAt desc | admin: payouts by state |
| support_tickets | userId, lastMessageAt desc | my tickets |
| support_tickets | status, lastMessageAt desc | admin: tickets |
| disputes | status, createdAt asc | admin: open disputes |
| disputes | status, resolvedAt desc | admin: resolved disputes |
| verifications | status, appliedAt asc | admin: waiting applications |
| page_audit | pageId, at desc | a Page's activity |
| conversations | participantIds (contains), lastMessageTimestamp desc | app: live list of my chats (newest 300) |
| pageConversations | pageId, lastMessageTimestamp desc | app: a Page's inbox (newest 500) |
| pageConversations | visitorId, lastMessageTimestamp desc | app: my threads with Pages (newest 500) |
| store_orders | buyerId, createdAt desc | Salog Store: my orders (`GET /api/store/orders`) |
| store_orders | status, createdAt desc | Salog Store admin: orders by state |
| store_orders | creditState, createdAt desc | Salog Store admin: orders owed on credit |

The three `orders` indexes by buyer, seller and Page are also what an ordinary download of "my
orders" asks for (the newest 100 in each role - `OrderSync`).

Single fields, for queries across collections:

| Collection name | Field | Asked for by |
|---|---|---|
| team | adminIds (contains) | app: which pages am I an admin of |
| team | editorIds (contains) | app: which pages am I an editor of |
| messages | messageType | server: the one-time move of old voice messages to the private bucket |

## Two safeguards in the server

`listInOrder()` and `newestPostIds()` in `functions/index.js` go back to the old way (any N, sorted)
in two cases, so that a list is never emptier for using an index:

1. the ordered query fails (the index is missing or still being built);
2. the ordered query returns fewer documents than Firestore counts. A document that has no value in
   the field ordered by is in no ordered answer, and old documents may lack one.

Both are logged. `ORDER-6` (functions/test/mocked/lists-in-order.test.js) fails if a list asked for
in order has no index in the file.

## Adding one

1. Add it to `firestore.indexes.json`.
2. Merge that first. The log of "Deploy Firestore rules" on main shows `asked for`, and on a later
   run `there already (READY)`.
3. Only then merge code that depends on it - or write the code with a fallback, as above.

## What the app's bounded lists leave to something else

A live list that follows "the newest N" does not show the rest by itself. Each has its way:

- Orders: `syncOrdersFromFirestore` reads everything the first time on a phone and once a day; in
  between, the newest 100 in each role and, one by one, the older orders the phone holds that are
  not finished (`OrderSync`). A finished order (money released or returned) is not read again until
  the daily read.
- Chats: all of a person's chats are read once on a phone (`restoreChatList`) and kept in its store;
  the listener then follows the 300 most recently active.
- Page threads are not kept on the phone: a thread older than the 500 most recently active is not in
  the list until one side writes in it again. There is no "load older threads" yet.

In each, if Firestore refuses the "newest" query, the app falls back to listening to (or reading)
all of them.
