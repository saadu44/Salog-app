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

## Not done

- `syncOrdersFromFirestore` (app) still reads every order of the person each time. Reading only what
  changed needs an index on `updatedAt` and every change to an order to set `updatedAt`; that has
  not been checked.
- The app's listeners on a person's conversations and on a Page's inbox follow all of them, with no
  limit.
