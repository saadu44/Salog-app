# Salog Store: the company's own shop

A second app (`com.salog.store`) in which only the company sells. It uses the same Firebase project
(so a Salog account signs in to it) and the same server as Salog. This note is about the server side,
which lives in `functions/store.js`; the app is a separate Gradle project in this repository.

## How it differs from the marketplace

| | Marketplace (Salog) | Salog Store |
|---|---|---|
| Who sells | any approved seller | the company only |
| Money | held in escrow, paid out to the seller | paid to the company; nothing is held or paid out |
| Goods | `products` | `store_products` |
| Orders | `orders` | `store_orders` |
| Order id | made by the server | the Paystack reference itself, `STO-...` |

The two never share an order. A Paystack event whose reference begins `STO-`, or a refund named
`storerefund_...`, goes to the shop (`storeHooks` in `index.js`) and not to the marketplace.

## The shop's own Paystack account (optional)

The marketplace's Paystack account holds money that belongs to sellers until an order is delivered.
What the shop sells is the company's own. In one account the two are one balance, so a refund of the
shop's could be paid out of what is being held for a seller.

Set the Render environment variable `STORE_PAYSTACK_SECRET_KEY` to the secret key of a second
Paystack business and the shop uses that account for everything: starting a payment, checking one,
refunding. In that account's dashboard the webhook address is
`https://api.salogapp.com/api/paystack/store-webhook`; notices there are checked against that
account's key. The key is read from the server's environment only - no admin page, Firestore
record or file in git holds it. The apps hold no Paystack key at all, so nothing changes in them.

- Not set, malformed, or the same key as the marketplace's: the shop stays on the marketplace's
  account and the second address answers 404. The server's log says at start which account is in use
  (never the key).
- With its own account, the marketplace's "money owed" page no longer counts the shop's refunds
  (they leave a different balance), and a payment named `STO-...` that turns up in the marketplace's
  account is left alone and shown by the reconciliation report.
- Switch accounts while no shop order is open. A payment is refunded by the account that received
  it: an order paid into the old account cannot be refunded from the new one.

## Data (all three closed to every client by `firestore.rules`; only the server reads or writes)

- `store_settings/main`: name, open or not, categories, hours allowed to pay, and the three ways to
  receive an order: `pickup`, `company` (a fee for each state), `gigl` (the Salog account parcels are
  sent from).
- `store_products/{id}`: title, description, category, `priceKobo`, `compareAtKobo`, `stock`,
  `weightKg`, `images`, `active`.
- `store_orders/{STO-...}`: buyer, items as priced at checkout, `deliveryKobo`, `totalKobo`,
  `delivery`, `status`, `timeline`, `refund`.

All money is whole kobo.

## The life of an order

```
AWAITING_PAYMENT -> PAID -> PROCESSING -> SHIPPED ----------> DELIVERED
        |             |          |    \-> READY_FOR_PICKUP -> DELIVERED
        |             \----------+--------/
        v                        v
 CANCELLED / EXPIRED      REFUND_PENDING -> REFUNDED
```

- A basket is priced from the database. What the app sends is only which goods and how many.
- The order is written before Paystack is asked for a payment page.
- Stock is taken when the payment arrives, in one transaction with the change to `PAID`. A payment
  that cannot become an order (wrong amount, sold out meanwhile, the order already closed) is
  returned in full.
- A refund is given its name and written to the order before Paystack is asked, so a repeated
  attempt can never pay twice. `sweep()` runs every ten minutes: it closes unpaid orders whose time
  has passed and follows up refunds Paystack has not yet settled.
- The company moves an order one allowed step at a time (`NEXT` in `store.js`). Cancelling a paid
  order puts the goods back in stock and returns the money.

## Wholesale

The company sells to traders. A product says what one of it is (`unit`: piece, carton, dozen, pack,
bag, bundle, roll, crate), how many pieces are in one (`unitSize`), the fewest that can be ordered
(`minQty`), and may give lower prices from a quantity up (`tiers`: `[{ minQty, priceKobo }]`).
Quantity, price and stock are always counted in units. A quote tells the app the next lower price a
line could reach (`next`), so it can say "add 2 more and pay less".

## Credit

`store_buyers/{uid}` holds the trader's shop (name, market, state, phone) and their credit.

```
NONE -> REQUESTED -> APPROVED <-> SUSPENDED
              \-> REFUSED (may ask again after a week)
```

- Only the company moves a trader to `APPROVED`, with `creditLimitKobo` and `creditTermDays`.
  The shop setting `credit.enabled` only lets traders ask.
- An order on credit (`pay: 'CREDIT'`) is accepted at checkout in one transaction: stock is taken,
  the order starts at `PAID` with `creditState: 'OWED'` and `creditDueAt`, and its total is added to
  the trader's `owedKobo`. Refused if the total would pass the limit, or if any earlier order is
  past its day to pay.
- Paying it off, a part at a time or all at once, until its day to pay:
  `POST /api/store/orders/:id/repay { amountKobo }` starts a Paystack payment under the name
  `<order id>-R<8 hex>`. A part is at least 1,000 naira (or all that is left); at most 40 payments.
- Or the company records money it received itself (`.../settle { amountKobo, note, key }`); `key`
  makes one entry sent twice count once.
- Every payment has its own record, `store_payments/{name}`, written in the transaction that takes
  it off the order (`creditPaidKobo`) and off the trader's debt. A payment told twice is counted
  once. What a payment brings beyond what was owed is refunded, and only that part.
- Cancelling by the company: what is still owed is taken off the debt; each Paystack payment is
  refunded through its own record (`returnKobo`, or `laterKobo` if a refund of that payment is
  already on its way); what was paid by hand the company returns itself and is told how much.
- The trader may cancel an order on credit while nothing is paid on it and it is not yet being
  prepared.
- `GET /api/admin/store/returns` lists what is on its way back and not there yet.

Not yet: reminders before the day to pay, late fees, returning part of a delivered order.

## Admin

`/admin/store` (`functions/store-admin.html`), signed in to with an admin account like `/admin`.
Three parts: orders, products, settings. Pictures are made smaller in the browser, then sent to
`POST /api/admin/store/image`, which judges them by their bytes and stores them in R2 under `store/`.

## Not in this version

- A GIG Logistics shipment is priced automatically but booked by the company; the waybill number is
  typed in when the order is marked as sent.
- Goods already delivered cannot be returned through the app; no reviews of goods; sign-in is by
  e-mail and password only.

## Notices, language, updates (11 December 2026)

- **Notices to the phone.** The Salog Store app registers its phone with
  `POST /api/store/device { token, lang }` (`store_device_tokens`, closed to every client; an account
  keeps its newest five). The server tells the buyer when an order is paid, prepared, sent, ready,
  delivered, cancelled or refunded; when a payment towards credit is counted; when the company
  answers a credit request; and once when a debt is three days or fewer from its date and once when
  it has passed (`remindedSoonAt`, `remindedOverdueAt` on the order). A notice never holds up the
  work it is about. The shop inside Salog registers nothing: its phone's messages are Salog's.
- **Language.** The app sends `X-Lang: ha|en`; what the server says to a buyer is said in that
  language (`storeTalk.js`). STORE-24 fails if a sentence for buyers has no Hausa. An order's history
  is stored in English and shown by the app through its own words for each state.
- **Oldest app allowed.** `settings.app.minVersion` (a build number). An older Salog Store app shows
  only "Update". Set it only after that build is on Play Store.
- **Delivery by weight.** `company.includedKg`, `company.perKgKobo`: the state's fee covers that
  weight; each kilo or part of one above it costs that much. Both 0: one fee whatever the weight.
- **Least part payment.** `credit.minPartKobo` (default 100,000 kobo).
- **Crash reports.** The Salog Store app sends crash reports to Firebase Crashlytics (to be declared
  in Play Console's Data safety form).
- A product has no variants (size, colour).

## Invoices, receipts and the statement of account

Every order that is sold - paid for, or accepted on credit - has an **invoice**, and every payment
towards it a **receipt**. Each is numbered from one unbroken run (`INV-000001`, `RCT-000001`), given
in a transaction with the counter `store_counters/documents` (server only; the rules close it). A
number is given once and never changed or used again: a cancelled order keeps its invoice, which
then reads "Cancelled". Numbering is done after the money is written and can never stop money being
counted; if it fails, it is done when the invoice is next asked for.

Only the numbers are stored. The document itself is drawn each time from the order and its payments
as they stand (`invoiceOf`, `statementOf` in `functions/store.js`):

- `GET /api/store/orders/:id/invoice` - the buyer's own;
- `GET /api/store/statement` - what a trader took on credit and paid, with the balance after each;
- `GET /api/admin/store/orders/:id/invoice` - the same invoice, for the company to print.

The letterhead (registered name, address, tax number, closing line) is in the shop's settings.

**A paper is always in English**, whatever language the app or the admin page is in: it goes to
banks, accountants and tax officers. It has one layout in both places - the admin page's printable
sheet (`showInvoice` in `store-admin.html`) and the PDF the app draws on the phone with Android's own
`PdfDocument` (`storecore/.../Papers.kt`, no library): company and the paper's name at the head, who
it is for beside its numbers and dates, the goods in a table, the sums at the right with the balance
due in a filled bar, the payments received below. Neither place works out anything about money.

## The company's profile, and payments received by hand (13 December 2026)

**Profile.** Who the company is on its papers is in the shop's settings, and all of it is typed by an
administrator - nothing has a value until one is given, and a line left empty is left off the paper.
`invoice` holds the registered name, registered office address, TIN, footer, payment instructions
(printed only while a balance is owed) and the return policy; `profile` holds the RC number, business
address, state, country, e-mail, website, logo and the authorised officer's name; `contact` the
telephone and WhatsApp numbers; `storeName` is the trading name. None of `invoice` or `profile` is in
what a buyer's app is told (`GET /api/store/config`); it reaches a buyer only on their own invoice.

`PUT /api/admin/store/settings` lays what is sent over what is saved, section by section - a page that
sends one section cannot reset the others - and refuses, in words, what is wrong (too long, an e-mail
or website that is not one, a logo that is not one of the shop's own uploads) instead of cutting it
short; a refused change saves nothing. The admin page can preview an invoice from what is typed,
before saving: the same drawing as a real invoice, headed "SAMPLE".

**Payments by hand.** A payment the company received itself (cash, a transfer into its bank account,
its POS machine) is recorded by an administrator, never by a buyer, and always with: the amount, how
it came (`CASH`, `TRANSFER`, `POS`), the bank's or machine's reference (required unless cash), a
note, who recorded it and when - on the order and in a record of its own (`store_payments/HAND-...`),
besides the audit log. The receipt says how the money came.

- Towards an order on credit: `POST /api/admin/store/orders/:id/settle` (a part, or all that is left).
- For an order that is not on credit and still waits to be paid:
  `POST /api/admin/store/orders/:id/paid-by-hand`. The amount has to be the order's total exactly.
  It does what a payment through Paystack does (PAID, goods out of stock, invoice and receipt), and
  is refused if the goods are no longer all in stock.

Paystack knows nothing of such an order, so: a payment through Paystack that arrives for it as well
is not kept - it is written down under its own name and sent back whole (`secondPayment`, followed
up like every payment being returned); the buyer cannot cancel it from the app; and when the company
cancels it no refund is asked of Paystack - the order records what has to be returned by hand
(`returnByHandKobo`) and the admin is told.

## Goods returned (13 December 2026)

Off until the company switches it on (`returns.enabled`), with its own number of days after delivery
(`returns.days`, 1-90). A buyer asks from a delivered order's page: which goods and how many, why,
a note, up to three pictures (`POST /api/store/return-photo`, then `POST /api/store/orders/:id/return`).
One return per order; what the goods are worth is worked out by the server from the order.

The request is `store_returns/RET-...` (server only); where it stands is also written on the order.
The company answers under Orders → Goods returned (`/api/admin/store/goods-returns/...`):

    REQUESTED -> APPROVED or REJECTED (a refusal says why)
    APPROVED  -> goods back and looked at (/received: restock or not, amount) -> money back THE WAY IT CAME
                 REFUNDING   paid through Paystack: a refund there of exactly that amount, under the
                             payment's own record (store_payments/<order id>), followed up by
                             returnPayment and the sweep until it has arrived
                 REFUND_DUE  paid to the company by hand: the company returns it, then records how (/refunded)
                 REFUNDED    on credit and still owed: taken off the debt (a creditPayments entry
                             `by: 'RETURN'` - not money received, so it gets no receipt; the invoice
                             shows it as "Goods returned"). What a trader had already paid beyond the
                             debt is returned by hand.

Each step is a move from one state to the next, checked inside its transaction: a second tap or a
repeated request gives back nothing more. Nothing is refunded before the goods are back.
`deliveredAt` is written on an order from now on; older orders use the time of that step in their history.

## The company's staff (13 December 2026)

The owner is an administrator of Salog (as before). The owner may add staff: `store_staff/<uid>`
(server only) with one role - `MANAGER`, `SALES`, `INVENTORY`, `ACCOUNTANT`, `SUPPORT` - by the e-mail
address of an account that already exists. No account is created and no password handled.

- **At the door** (`storeStaffAuth`, index.js; used by the shop's admin routes only): an
  administrator is `OWNER`; anyone else needs a verified e-mail address and an active staff record,
  and comes in with their role - they are NOT made administrators, and no other admin route of the
  server lets them in. If the staff list cannot be read, nobody is let in.
- **At every route** (`gate` in `register`, store.js): each admin route is placed under one
  permission (`permOf`) and its work begins only if the role holds it (`PERMISSIONS`). A route not
  placed is the owner's alone, so one added later is closed until decided. Settings and the staff
  list are the owner's. Nothing about money received or returned is open to a role that does not
  handle money.
- A suspended or removed member is refused at their next request. Every change is in `admin_logs`
  under the uid that made it; the owner can read one member's activity (`/api/admin/store/activity`).
- The admin page asks `GET /api/admin/store/who` and shows only what the role may use. That is a
  courtesy; the lock is the server's.

What a role may do is fixed in the server (one table). Changing it is a code change with its test
(STORE-33 lists, role by role, every route each is shut out of).

## Stock, suppliers, expenses and the accounts (13 December 2026)

`functions/storeBooks.js`, reached only through the shop's admin routes and their gate.

**Stock.** Every change to a product's stock is written to `store_stock_moves` in the transaction
that makes it (`logMoves` in store.js): sold, a sale undone, returned by a buyer, bought in, opening
stock, and changes by hand (received, damaged, count corrected - each with a required note). Each
move records what the goods cost the company at that moment. A product has a cost price
(`costKobo`), which moves to the average of what is held when goods are bought in; it is never told
to a buyer, and of the staff only to those who buy goods in or keep the books.

**Suppliers and purchases.** `store_suppliers`; `store_purchases` (goods bought in: into stock, at
cost, owed to the supplier, in one transaction; payments to the supplier recorded against it, never
more than is owed). An entry sent twice is one entry (a key made by the page).

**Expenses and other money.** `store_expenses` (by kind); `store_funds` for money that is neither a
sale nor an expense - capital, a shareholder's loan and its repayment, drawings, cash banked,
Paystack's settlements and their charge - so that a deposit is never taken for income. A mistake is
voided with its reason and stays on record.

**The accounts** are not stored: they are read, each time, from those records and from the shop's
orders, payments and returns, as a double-entry journal (every event one entry whose debits equal
its credits) and summed into a trial balance, a profit and loss account for a period and a balance
sheet as at its end, with CSV exports of the journal and the trial balance. So a figure is always
traceable to a record, and a correction is made where the mistake is. The chart of accounts is fixed
(`ACCOUNTS`). The report says what it could not read in (products without a cost price, payments
recorded before the method was asked for, money returned by hand on cancelled orders).

**VAT** is off by default (`tax.vatEnabled`). When on, prices are taken to include it: nothing a
buyer pays changes; each order fixes how much of its total is VAT (not on products marked
zero-rated; on delivery only if set), the invoice shows it, and the books credit it to "VAT
collected" instead of sales. The shop works out no tax to pay and files nothing.

This is book-keeping for the company and its accountant - not audited accounts, not a tax return.

## Why the shop is now as quick as Salog (13 December 2026)

Salog reads its lists straight from Firestore, which keeps a copy on the phone: they show at once.
The shop asked its server (Render, free plan: asleep after 15 idle minutes, a minute to wake) for
every list. Now:

- **The catalogue is read like Salog's lists.** The server writes the goods - exactly what the list
  route answers (`productView`), never the product's own record with its cost price - and the public
  settings to `store_public` (`goods`, `goods_<i>`, `config`; text, in pieces under a megabyte), a few
  seconds after anything changes (`publishCatalogue`, `catalogueDue`). Rules: a signed-in (verified)
  account reads, nobody writes. The app (`storecore/.../Catalogue.kt`) listens to it: instant from the
  phone's copy, live when a price or the stock changes, searched and filtered on the phone. If it
  cannot be read, `Api` asks the server as before. Nothing read there decides a price or the stock of
  an order - the server still does, at checkout.
- **Orders and "Me"** are fetched when the app opens, beside the goods, and shown from the copy kept
  on the phone until the fresh answer arrives.
- **The server is kept awake** by `.github/workflows/keep-awake.yml` (a request to `/health` every
  10 minutes). GitHub's schedule can run late, so it may still sleep occasionally; a paid Render plan
  is the lasting fix.

## Goods for this buyer (13 December 2026)

`GET /api/store/for-you` answers, to the buyer alone, two short lists worked out from **their own
orders and nothing else** (no record is kept of what anyone looks at or searches for): `again` -
what they have bought before, most often first; `picked` - other goods of the kinds they buy, the
best-selling first (for someone who has bought nothing: what sells best, from the stock history of the
last 60 days). Only what can be bought now; each product as the list route answers it. Cancelled and
unpaid orders count for nothing. It is one person's, so it comes through the server and is not part
of `store_public`. The app shows them as two rows above the goods on the shop's front.

## Sold at the counter (14 December 2026)

A sale to someone who walks into the shop is made on the admin page ("Sell") and recorded as an
ORDER like any other - `channel: 'COUNTER'`, no buyer's account (`buyerId: ''`) - so the stock, its
history, the invoice and receipt, the reports and the books all know of it without a second way of
selling. `POST /api/admin/store/counter-sale` prices the basket as the app's checkout does (same
prices and quantity steps), takes the stock in one transaction, and writes the order already
`DELIVERED`, paid to the company by hand (method required; reference unless cash), with who sold it.
`key` names the sale: sent twice, it is one sale (the order's id is made from it).
`POST /api/admin/store/counter-quote` answers what a basket comes to and changes nothing.

Permission `counter`: the manager and the sales officer (and the owner). A discount
(`counter.discount`) is the manager's and the owner's, never more than the goods, written on the sale
with who gave it. A mistake at the till is undone with the shop's cancel (allowed for a counter sale
after delivery; not for an app order): goods back into stock, and the money to hand back said.
The customer's name and phone are optional; with none the receipt says "Walk-in customer".
Not built: barcode/SKU scanning, a thermal-printer layout, working with no network.

## Purchase orders, goods-received notes and expense approval (14 December 2026)

Both rules are settings, off until the company sets them (`approvals`).

**Purchase orders** (`store_purchase_orders/POR-...`, server only). `REQUESTED` (asked for by anyone
who may buy: manager, stock keeper) -> `APPROVED` (it gets its number, `PO-000001`...) or `REJECTED`
(with the reason) -> `RECEIVED` or `CANCELLED`. Deciding is permission `purchases.approve` (manager,
owner), and never one's own request unless the owner. An order moves no stock and no money. The goods'
arrival does: `POST /purchases` with `orderId` records what actually came at what it actually cost
(it may differ from the order; only products on the order; same supplier; once), and that purchase is
the goods-received note, numbered `GRN-000001`... With `approvals.purchaseOrders` on, goods are
received only against an approved order - the owner excepted.

**Expenses.** With `approvals.expensesAboveKobo` set, an expense of that much or more recorded by
anyone but the owner is `PENDING`: it is on record but not in the accounts until the owner approves
it (`POST /expenses/:id/decide`, placed under no permission - the owner's alone); a refused one stays
on record as `REJECTED` and is never counted.

The admin page prints a purchase order and a goods-received note (English, the company's letterhead).
Not built: purchase requests as a step separate from the order, part deliveries against one order,
matching a supplier's invoice to the note.

## Product codes, the bank against its statement, and discount codes (14 December 2026)

**Product code (SKU).** Optional, unique among products, upper case (`A-Z 0-9 . _ -`): the number
under the goods' own barcode, or the company's own. Kept on the product; told to the admin page only.
At the till a product is found by typing its code, by a handheld scanner (which types it and presses
Enter), or by the phone's camera where the browser can read barcodes (`BarcodeDetector`; no button
elsewhere). The product form can fill the code by scanning the goods. Not built: printing labels.

**Bank reconciliation.** `GET /api/admin/store/bank` lists every movement the books show in the bank
account (1010), from the journal; `POST /bank/tick` marks one as seen on the bank's statement
(`store_bank_seen/<key>`, server only - a note about a movement: it changes nothing in the accounts).
The page compares what is ticked with the statement's closing balance and says which way a difference
lies. Something on the statement that is not listed has to be recorded (an expense; Other money).

**Discount codes** (`store_coupons/<CODE>`, `store_coupon_uses/<order id>`, server only; the manager's
and the owner's to make - permission `promos`). Per cent or an amount off the GOODS of an app order,
never delivery; bounds: least goods, most off, first and last day, orders in all; once per buyer. The
server works it out at the quote and again at checkout (`withCoupon`); a code that cannot be used is
said (`couponProblem`), and stops a checkout that sends it. A use is counted when the order is SOLD,
once per order; an unpaid order uses nothing; a buyer with an unpaid order carrying a code cannot put
it on another. The count is checked when the order is made, not again at payment. An order a code
would bring to nothing is not made in the app. VAT, if charged, comes down with the discount; goods
returned from a discounted order are worth what was paid for them. The app has a code box at checkout.

## Packs with a run of sizes (14 December 2026)

For goods sold by the bag or carton with sizes and colours inside (shoes, clothes): a product has
`sizes` (as the company writes them, "36 - 41") and `colours` (up to 12). How many pieces the pack
holds is `unitSize`, and the price of each is the price divided by that - both there already. The same
goods in another run of sizes ("40 - 45") is another product, with its own price and stock: a buyer
picks the pack, not sizes inside it. Buyers see sizes and colours on the tile and the product page,
and can search by either. Not built: choosing single sizes or colours out of a pack.

## Customer service: returns in full, refunds with evidence, complaints, tracking, notices

Added in December 2026 on top of "goods returned". What changed, and what was decided.

**Returns.** Three more reasons (wrong size, missing items, does not work). A request may carry one short
video (MP4/WebM, 15 MB) beside its three pictures. The buyer can take a request back while it is still
unanswered, and can say how the goods were sent back once it is approved. A return that ended with
nothing given back (refused, or taken back) leaves the order able to be asked about again - three
requests an order at most. One open return per order remains the rule, which is what stops the same
goods being asked for twice. NOT done: a second return on an order after one was refunded.

**Refunds.** The money still goes back the way it came unless the company chooses otherwise: when the
goods are back, whoever completes the return may send a Paystack-paid order's money back by the
company itself (`refundBy: 'HAND'`). Money the company hands back is recorded only with a person's
confirmation that it has reached the buyer, and its evidence - bank, account name, the LAST FOUR digits
of the account number (the whole number is never stored), the transfer's reference; or, for cash, the
name of the person it was handed to; the day; optionally a picture. The buyer never chooses a method
and has no route that gives money back. `GET /api/store/refunds` shows a buyer what HAS been given
back or is on its way - never a request, never the method or the bank.

**Stock and the books.** Goods go back into stock only when they have come back and were marked fit to
sell. Ones that were not are written as `RETURNED_UNSELLABLE` stock moves: no stock, no account - their
cost stays in cost of goods sold. A hand-back sits in 2100 (refunds owed) until recorded, then leaves
1010 (bank) or 1000 (cash). Nothing new is posted; the journal is still derived from the records.

**Complaints and support (`storeCare.js`).** One thing: a ticket (TKT-000001...) with a conversation.
A report of an order (not delivered, wrong, damaged, short, not as shown) is a ticket of kind DISPUTE:
it names the order, one may be open per order, and it cannot be settled without saying how and what
was decided. Deciding records a decision - it moves no money. States: OPEN, UNDER_REVIEW,
WAITING_FOR_CUSTOMER, WAITING_FOR_ADMIN, RESOLVED, CLOSED. A buyer writing in a settled ticket opens it
again; a closed one only staff can reopen. No route deletes a ticket or a message. Staff are never
named to a buyer. NOT real-time: the app asks again while a conversation is open, and a reply is
pushed. Attachments are pictures only (no documents).

**Roles.** `support.read` (manager, support, sales) reads tickets and a buyer's history; `support`
(manager, support) answers and decides. Completing a return and recording a refund stay under
`payments`. `/orders/:id/track` is under `orders`.

**Where an order is.** The order's states are unchanged. Between them: stage PACKED (while PROCESSING)
and OUT_FOR_DELIVERY (while SHIPPED), the carrier, a tracking number, the day it is expected, a note,
and a picture as proof once DELIVERED. A stage is told to the buyer once.

**Notices.** Everything a buyer is told is also kept in `store_notices` (both languages) and listed by
`GET /api/store/notices`; an event told with a key is kept and pushed once. Deleted with the account.

**New collections** (server only; rules tests SO-3): `store_tickets`, `store_ticket_messages`,
`store_notices`. New fields on orders: `stage`, `track`, `disputeId`, `disputeOpen`, `returnTries`,
`returnSentAt`; on returns: `videos`, `sentBack`, `refundBy`, more of `given`.

## Customer service, second pass: several returns, refunds that go wrong, documents, targets

**Several returns from one order.** When a return is finished (REFUNDED) what is left of the order may
be asked about again; one return is open at a time. `order.returnedQty` counts what has come back of
each product, and a request can never ask for more than `bought - returned`. Money: `order.returnedKobo`
is the sum given back; a return may give back at most the goods' value (their share of any discount
taken off) plus what is left of the delivery fee (`returnDeliveryKobo`), never more than is left of
the order's total, and through Paystack never more than is left of what was paid. Requests that came
to nothing are limited to 3; requests in all to 12. The payment's own record (`store_payments/<order>`)
is used again by a later return only when the one before has wholly arrived; every name a refund was
asked under stays on it (`refs`, `trail`). The journal posts each return once, from its own record.
VAT: a line's value is what the order recorded for it; nothing here works tax out.

**Refunds that go wrong.** What Paystack said of each attempt is kept (`trail`: name, answer, time). A
failed refund is asked again under a new name by the sweep, as before. NEW: the first failure of a
payment is said once to the company's people and once, plainly, to the buyer; "needs attention" once
to the company; still not arrived after two days, once to both. The buyer's list shows FAILED while
it stands failed. Nothing of the payment's references is shown to a buyer.

**Documents.** A PDF (by its bytes, 5 MB) may go with a complaint or a message, two at most. Its
address is given to no client: a message carries only how many it has, and the bytes are handed out by
the server to the ticket's own buyer or to staff holding `support.read`, as a file to keep
(`Content-Disposition: attachment`, `nosniff`, sandboxed). LIMIT: the bytes sit in the same R2 bucket as
the shop's pictures, under an unguessable name; the bucket itself is public by address. A bucket with
no public address is needed for storage that is private in itself - that is a change to the R2 set-up,
not to this code (the server already reads the object with a signed request). Pictures and the return
video are still shown by address.

**Response targets.** `settings.support` holds hours by priority. A ticket waits from its buyer's FIRST
unanswered message; past the target it is overdue: marked, counted, filterable, and said to the
company's people once per wait (sweep). Escalating makes it urgent, with the name and reason kept.
Nothing is closed for waiting.

**Who did what.** A return keeps a `log` (who, when, what, from, to, why); a ticket's history says what
each value was before it changed. Choosing to return a Paystack-paid order's money by hand needs a reason.

**The app.** A tapped notice opens what it is about: a complaint's conversation (`ref` in the push), the
list of money given back, or the order. Only names shaped as the server makes them are passed on, and
everything opened is asked of the server as the signed-in person.

## After the production-readiness audit (14 December 2026)

What the audit found, checked again against the code, and what was done. Code only: what needs the
owner's hands (Render, Google Cloud, Firebase, Paystack) is listed in the pull request, not done here.

- **The accounts read everything.** `journal()` pages through every record (a thousand at a time by
  document name). The 3000 ceiling is gone; a ceiling of 500,000 a kind remains and is said if met.
  Still worked out afresh at each opening: that is slow before it is wrong, and is the next thing to change.
- **Closing a month** (`store_periods/<YYYY-MM>`, the owner's alone): keeps the trial balance and the
  profit as they stood; no expense, fund entry or purchase can be dated into a closed month and none in
  it voided, until it is opened again with a reason. A sale's record cannot be shut that way, so the
  month worked out now is shown against what was kept (`driftKobo`).
- **Chargebacks** (`store_chargebacks/<Paystack's id>`): `charge.dispute.create|remind|resolve`, signed
  as every Paystack notice is. Said when one opens and when it ends. While one is open no return on
  that order gives money back. How it ended is recorded by a person; only LOST is posted (4950 against
  1020). Paystack's own words for the outcome are kept, not interpreted.
- **A second step.** `settings.security.require2fa`: every change under a money or settings permission
  needs a sign-in that used a second factor (read from the token). It can be turned on only by someone
  signed in that way. The admin page enrols an authenticator app and asks for its code at sign-in. The
  project must allow TOTP (Identity Platform): the owner's button calls `enableTotp`.
- **Two people.** `settings.security.twoPeopleAboveKobo`: a hand-back of that size is recorded by
  someone other than whoever completed the return.
- **Evidence in the private bucket** when `R2_PRIVATE_BUCKET` is set: return pictures and video,
  complaint pictures, refund and delivery proofs. Kept as `r2key:<name>`; shown through addresses the
  server signs for fifteen minutes. Clients are unchanged. What was stored before stays public.
- **Erasing an account** takes the name, shop name and phone off its complaints and returns.
- **Every open ticket** is listed, counted and reminded about, however old.
- **Trouble** (`store_ops/state`): a failed job, notice or route is kept and said, once an hour a kind;
  the job writes when it last finished and the admin page says when that is too long ago.
- **App Check**: the app sends its token; `STORE_APP_CHECK` = `report` or `enforce` decides.
- **Indexes** for notices, tickets, messages and returns by buyer.
- **Paystack's account**: the books say when it holds money with no payout recorded for a week, or is below zero.

Found NOT to be faults: expenses and fund entries already had repeat-protection (the page sends a key).

### Review of the remediation (same day)

- **No limit leaves anything behind.** Erasing an account pages through all its notices, complaints and
  returns; open tickets are read a thousand at a time until there are no more. Both can be run again after a failure.
- **Old evidence** is moved by the owner from Settings (`/evidence`, `/evidence/move`, `/evidence/purge`):
  copy, read back, compare size and SHA-256, and only then re-point the record; each move is logged
  (`store_evidence_moves`). Public copies are removed only on a separate request, a week or more later,
  after the private copy is proved again and the record is seen not to use the public address.
- **App Check, both apps.** The gate is `appCheckGate.js`. The shop's module sends the token on every
  signed-in request; Salog's own one request to the shop (the shelf row) now sends it too; the shop's
  activity sets App Check up even when Salog is started straight into it.
- **The second step** now also covers prices (`goods`), sales at the counter and cancelling a paid order.
  Reading is never held back. Enrolment happens between the browser and Firebase, so someone without a
  second step can always set one up; the requirement is switched off only by someone who has one. An
  owner who loses the authenticator removes that factor in the Firebase console and enrols again.

## The shop app's screens and the admin page on a phone (15 December 2026)

The buyer's screens follow what large shopping apps do, with the shop's own facts only:

- Front: a top in the brand's colour (the status strip with it) holding the search box, which searches as words are typed; a strip of what the shop offers, read from its settings (delivery ways, return days, credit) - never a promise the settings do not make; categories to tap; shelves (prices cut, buy again, picked); then every product, more fetched as the end comes into view.
- A product in a list can be put in the basket there ("+", which becomes "− n +"). The least that can be ordered goes in; below it, it comes out.
- Product page: pictures swiped one at a time with a counter; the way back and the basket stay over the picture; adding does not close the page; other goods of the category under the description.
- Foot of the screen: Home, Categories, Basket, Orders, Account. Every screen but the front has a back arrow; the phone's Back leads to the front before it leaves the app.
- Checkout: the four parts are numbered, a choice is a box drawn round when chosen, the total stays beside the pay button. What is priced and how is unchanged (the server).

The admin page on a phone: four places at the foot (Orders, Sell, Goods, Service) and "More" for the rest; a sheet has a back arrow; the phone's Back closes the sheet on top, then leads to the first place (one extra history step is kept while there is something to go back from; the page never moves the history itself). The server's trouble note is a boxed alert.

Not seen on a real phone by the author: the app's screens were written without an emulator. The admin page was rendered in a browser at phone and desktop sizes.

## Who sees credit (15 December 2026)

Buying on credit is shown at checkout only to a trader the company has allowed it to; nobody else is told there that such a way to pay exists, and the shop's front does not advertise it. A trader gets it in one of two ways: they ask on their account page and the company answers; or the company gives it of its own accord - on the admin's Traders page a trader is found by the phone number of their shop (`GET /api/admin/store/buyers?phone=`) and given a limit and days to pay. Only a trader who has filled in their shop details can be given credit. The server has always refused a credit order from anyone not allowed.

## The shop's day is Nigeria's (15 December 2026)

A day, a month and a year in the accounts, in a closed period and in a coupon's dates begin at midnight in Lagos (UTC+1 all year), not at midnight UTC. Before this, what happened between midnight and one in the morning in Lagos was counted with the day, month or closed period before. Records made earlier carry midnight UTC as the time of their day, which is one o'clock of the same Lagos day, so they stay in the day and month they were in. A month closed before this change was summed over the UTC month; if it had entries in that first hour its "what changed" figure will show them (none is known: no month has been closed in production to the author's knowledge, which the author cannot see). The admin page turns a stored time into a date the same way (`lagosDay`), whatever clock the browser keeps.

The Android build workflow runs only when the apps' own files change (`app/`, `store/`, `storecore/`, Gradle files); a server-only change no longer spends about 35 minutes of Actions time.

## A paper as a picture or as a PDF (15 December 2026)

Under an invoice or a statement the person chooses the format. In the app: "PDF" or "Picture" above Save and Share; the picture (PNG) is made from the PDF just drawn (`Papers.picture`, the phone's own PDF reader), pages one under another at twice the size, the empty foot of the last page cut off; a paper longer than six pages stays a PDF. In the admin page: "Picture" beside "Print or PDF" under every paper; the paper on the screen is drawn into a PNG in the browser (nothing is sent anywhere). A logo the file server will not hand over as data is left out of the admin's picture. The admin's picture was checked in Chromium; the app's part has not been compiled or seen (Actions is not running).

## A QR code and the company's seal on an invoice (16 December 2026)

Every invoice carries, at its foot, a QR code that leads to `https://api.salogapp.com/store/check/<order id>`: a public page of the shop's server that says what the paper should say - whose it is, its number and date, the customer's name, total, paid, balance, state - so that an altered or made-up paper shows itself. No sign-in; no telephone, address or goods on it. The address holds the order's own id, which cannot be guessed (ten random hex digits and its moment); an id that is not an order's, or an order never invoiced, gets one and the same "not known" answer (404). Rate-limited as the other public page is.

The pattern is made by the server's own code (`functions/qr.js`: byte mode, level M, versions 1 to 6, mask by the standard's penalty rules; no package) and sent with the invoice as rows of 0 and 1 (`invoice.qr`); the admin page and the app only draw its squares. When the maker was written, 21 patterns of every size it makes were read back with OpenCV's QR reader; two are pinned by fingerprint in `test/mocked/qr.test.js`. The admin page's picture and print rendering of an invoice were also read back with the reader.

The seal: Settings, beside the logo - "Company seal (stamp)". Kept as the logo is (a picture uploaded from that page only, laid on white), sent as `seller.seal`, and drawn over the authorised officer's name on the invoice in the admin page and in the app's PDF and picture.

### The seal and the logo in a paper saved as a picture (16 December 2026)

A browser may show a picture from the file server but may not copy it into a picture of its own unless that server permits it, so the admin page's "Picture" left the seal and the logo out. The server now hands the two over as data when asked (`?pictures=1` on the admin invoice route and on the admin settings route; `paperPictures` in `store.js`): only the logo and seal saved in the settings, only the shop's own uploads, only real pictures of at most 2 MB. The app was not affected by that (it fetches the pictures itself for the PDF); its on-screen invoice now shows the seal and the code too, which before were only in the saved PDF or picture.

### One invoice, one reading (16 December 2026)

An audit of the invoice as it is produced in four places (the admin page's paper, the app's screen, the app's PDF and picture, the page a paper is checked on) found them disagreeing, which matters now that a paper is compared with that page:

- The date of an invoice on credit became the day the debt was settled. It is the day the goods were taken, and does not move; paid at once, it is the day of payment.
- A day was written in the device's own time zone and style ("5 Dec", "05 Dec", a phone abroad a day off). Everywhere it is now the day in Nigeria, as "05 Dec 2025" (`paperDay` in `store.js` and the admin page; `Papers.day` in the app).
- An amount with kobo was "₦1,234.5" on the admin page and the check page and "₦1,234.50" in the app. Both digits everywhere.
- A sale at the counter said "Paid in advance" and "Delivery: Free" in the app; it says "Paid at the counter" and nothing of delivery, as the admin page does.
- A long product name was cut short in the app's PDF; it is carried onto a second line.
- The check page left out what was returned or refunded for returned goods; it shows it.

Then, the same day:

- What the paper is called is the server's word (`invoice.title`): SALES RECEIPT when the goods were paid for in full as they were sold (in the app or at the counter); INVOICE on credit - also once the debt is paid - and for an order undone. Its number is the invoice number either way.
- The statement's PDF carries the company's seal at its foot.
- The seal is kept as a PNG with its see-through ground (a logo is still laid on white as a JPEG).
- The app's paper wording has a unit test (`PapersTest`: the day in Nigeria from any phone zone; how a payment came). The drawing itself is still untested: it happens on the phone.

Left as it is: no paper is sent by e-mail (the server has no e-mail service; that would need one, with its own key); the statement carries no QR code (there is no page to check a statement on).

### The app's paper is the admin page's paper (16 December 2026)

The app drew its invoice on an A4 page with measures of its own (smaller letters, other spacing, the foot at the bottom of the sheet), so the paper a customer saved did not look like the one the company saved. `Papers.kt` now draws with the admin paper's measures (`.paper` in `store-admin.html`, as drawn 720 wide for its picture): the same letter sizes, row heights, sums block, foot in the middle under a line, seal and code on one line; its table columns are set by the rule a browser uses for an HTML table (`Sheet.columns`). The page is 720 by 1018 (A4's shape). A picture is made from the paper on one long page, 1440 across, as the admin's is - not from stacked sheets with their empty feet. A one-page paper carries no page number.

How it was checked: the new drawing was first written for a browser canvas with the same numbers and laid beside the admin page's picture of the same invoice (two invoices: short names, and a long name that wraps) until they agreed to within a few pixels; the Kotlin is a transcription of that. It has been compiled, not seen on a phone. The letters themselves differ by device (the phone's Roboto; the browser's own face).

### An invoice keeps who issued it (16 December 2026)

The company's details on an invoice (legal name, address, registration, telephone, logo, seal), the authorised officer's name, the words on returns and the closing words were read from the settings every time the invoice was drawn. The day any of them changed, every invoice ever issued changed with it - also on the page a paper is checked on, so a paper printed earlier no longer agreed with it.

They are now written onto the order (`paper`: `at`, `seller`, `officer`, `returnPolicy`, `footer`) in the transaction that gives the invoice its number (`numberDocs`), and `invoiceOf` reads them from there. An invoice numbered before this takes the settings as they are the first time its owner or the company asks for it, and keeps them; what they were on its own day was never recorded. The public check page records nothing. How to pay is not kept: it is an instruction for money still owed and must be today's account. A statement is "as at today" and carries today's details.

The admin page's picture of an old invoice is handed the logo and seal that invoice was issued with (`paperPictures`, second argument). A logo or seal file is not deleted when it is replaced in the settings, so the kept addresses go on working.

### A long name in the sums goes on to a second line

On the app's paper a name in the sums ("Delivery (collected at the shop)") was cut with "..." where the admin page's
paper breaks it on to a second line. The app now does as the admin page does: the name takes the room the amount
leaves, and what does not fit goes underneath, the amount staying on the first line.

### Credit notes, the amount in words, the small receipt, papers by e-mail (16 December 2026)

**Credit note.** Goods taken back get a paper of their own: `CN-000001`, in its own unbroken row (the count `note` in
`store_counters/documents`, beside `invoice` and `receipt`). The number is given once, by `numberNote`, when the goods
have come back and what is given for them is fixed (the return is REFUNDING, REFUND_DUE or REFUNDED, for more than
nothing) - never for a return only asked for or approved, never for one that gave nothing back. Like an invoice it keeps
who issued it (`paper` on the return). The order is told the number (`creditNotes`), so its invoice names it
("Refunded for goods returned (CN-000001)") and the app can open it. `noteOf` gives it THE SHAPE OF AN INVOICE with
`kind: 'CREDIT_NOTE'`, so the admin page and the app draw it with the drawing they already have, in other words:
Goods returned / Deduction / Delivery fee returned / Total credit, then what became of the money (`settled`).
Its QR code leads to the same public page (`/store/check/RET-...`). Not covered: an order cancelled and refunded whole -
its invoice says "Cancelled" itself.

**Amount in words.** `functions/words.js` (`nairaWords`): the total of an invoice and of a credit note, written out
("One hundred and thirty thousand, one hundred naira only"). The server writes it (`words`); the papers only show it.

**Small receipt.** The admin page's "Small receipt" sets the same paper out for a receipt printer's roll and prints it
through the browser. The roll's width is the company's setting (`invoice.rollMm`: 80 or 58), so buying a printer needs
no change of code. It prints through the computer's or phone's own printing; the app does not talk to a printer itself.

**E-mail.** `functions/storeMail.js`. `POST /api/admin/store/orders/:id/email { to, returnId? }` sends the invoice (or
that return's credit note) to an address typed on the admin page. OFF until the server has `BREVO_API_KEY` and
`STORE_MAIL_FROM` in its environment (Render only - never an admin page, Firestore or git); until then the route says
"not set up" and sends nothing. Never run against the real service: only against a stand-in.

**The app's drawing is tested.** `PaperDrawingTest` draws the invoice and a credit note on a picture under Robolectric's
real graphics and examines it: nothing in the margins, nothing under the paper's end, and each added part (the amount in
words, a second line of a product's name, a wrapped name in the sums, a line of `settled`) makes the paper longer by
exactly its height. `Papers.Sheet` draws through `Pages` (a PDF on a phone, a picture in the test).

**Any printer.** The company is not tied to one size of printer. An ordinary printer prints the full page ("Print or PDF");
a receipt printer prints the small receipt, on a roll of ANY width from 40 to 120 mm (`invoice.rollMm`; 80 when not said).
`invoice.printAs` ('PAGE' or 'ROLL') says which of the two a sale at the counter opens on - the other stays one press away.
WHICH PRINTER is not the page's to choose: a web page cannot pick or remember a printer. The browser's print window does
(it remembers the last one used), and the device's default printer is set in the device's own settings.

### What was left of the papers (16 December 2026, second round)

- **A cancelled invoice gets a credit note** (`numberCancelNote`, `cancelNoteOf`): for the whole of it, in the same row of
  numbers, once, at the moment of cancelling (or when first asked for) - only where the order HAD an invoice. Kept on the
  order as `cancelNote`. What became of the money is said as far as the shop knows it: off the debt; through Paystack,
  "being refunded" or "refunded"; paid by hand, only "for the company to return" - NOTHING RECORDS the handing back of a
  cancelled order's money, so the note does not claim it happened (status VOIDED: "Invoice cancelled").
- **Numbers follow the days**: a return from before credit notes had numbers is numbered when first asked for, after
  every older one that is still due a number (`numberNoteInOrder`).
- **Every note of an order** is on the order's view (`creditNotes`) and opens in the app; the trader's statement names the
  note on the row of goods returned (`creditPayments[].note`).
- **A sales receipt says its own number**: paid in full by one payment, the paper shows "Receipt no" (that payment's RCT
  number) above "Invoice no" (`receiptNo`). Paid in parts, the receipts are listed and none stands for the whole.
- **"No signature is required"** is no longer said on a paper that names who authorised it or bears the seal.
- **The small receipt** carries the company's logo, in black and white.
- NOT DONE: a file attached to the e-mail. The paper is in the message itself. Attaching the picture would need the server
  to accept a large upload on that route (the server takes 50 kB of JSON at most, everywhere, on purpose).

### Credit at the counter, and customers of the shop alone (16 December 2026)

- **Goods taken at the counter on credit** (`counter-sale` with `pay: 'CREDIT'`, `counterOnCredit`): to a trader of the
  app or to a customer of the shop alone. The order is like any taken on credit in the app (owed until paid, a day to
  pay, its total added to what the customer owes, one transaction with the stock) and like any sale at the counter
  (handed over at once, STO-C<key>). EVERY guard of credit in the app holds here too, with the same words: credit switched
  on, credit allowed, nothing overdue, within the limit (counting what is paid now), no account being deleted - checked
  before (so the till can say so) and again inside the transaction.
- **Only the manager and the owner** may sell on credit at the counter (`counter.credit`): a member of staff is giving
  the company's goods away on the customer's word. The sales officer may still sell for money.
- **Part paid now** (`paidNowKobo`, with how it came): the first payment on the order, with its own receipt.
- **A trader of the app is told at once** (notice COUNTER_CREDIT), so goods put on their account that they did not take
  are seen the same day.
- **A customer of the shop alone** (`store_buyers/SHOP-<20 hex>`, `offline: true`): made by those who give credit, with a
  name, a phone number, a limit and days to pay. ONE RECORD A PHONE NUMBER: a number already a trader's in the app, or
  another shop customer's, is refused; the number is held by `store_shop_phones/<number>` in the same transaction. A name
  no app account can have: notices (`tell`) and the deletion of accounts never reach one.
- **Statement for the company** (`GET /buyers/:uid/statement`): printed or sent as a picture to a customer with no app.
- **More than one number**: a shop customer's record holds up to three (`phone`, `otherPhones`); every one is held in
  `store_shop_phones` and checked.
- **One person, two records** - a shop customer who later opens the app:
  1. an app account whose number is held by a shop customer cannot be given credit of its own (refused at approval);
  2. before approving an app account's credit, the admin page asks "do they already have a credit account at our shop?"
     and shows the shop customers who may be the same person - by a number first, or by a name or shop name alike
     (`GET /buyers/:uid/alike`; common words of shop names are not counted). By name it is only shown, never refused:
     many people share a name;
  3. JOINING (`POST /buyers/:uid/join`, those who give credit, `confirm: true`, the limit stated again): in one
     transaction every order, payment and return of the shop record becomes the app account's (`joinedFrom` kept on
     each), what it owes is added, its numbers are held for the account, the shop record is closed (`joinedTo`). Papers
     already given keep their numbers, dates and names. Never automatic: anyone can write another's number in the app.
- What no code can stop: a person who gives a different name AND a different number on purpose. That needs the
  company's knowledge of its customers, or an identity number (BVN/NIN) the shop does not collect.
- NOT DONE: reminders to a shop customer (they have no app - the overdue list on the admin page is where they are seen).

### Fixes from the third audit (PR #31, third commit)

- **B1** Joining gathers orders, payments and returns outside the transaction; it now goes ahead only if the shop record
  is unchanged since (what it owes, and when it last changed), else it gathers again (up to three times).
- **B2** An app trader cannot save a number the shop holds for another customer (`PUT /api/store/me`, in a transaction).
- **B3** An app trader's number is kept in one form (0 and ten digits); the bare ten-digit form is also searched.
- **T1** `security.ownerCreditAboveKobo` (default 0): a shop customer given that much credit or more - when made, given
  or raised - waits for the OWNER; made by staff it is a REQUEST. A manager may join two records, but at no more than
  the larger limit either already had. A joined shop record is given no credit again.

### Goods brought back to the shop; a cancelled order's money handed back (third audit, F1 and F2)

- **Take-back** (`POST /orders/:id/take-back`, permission `returns`): goods brought to the shop by anyone who bought - a
  walk-in sale, a shop customer, an app trader in person. The company takes it down already APPROVED (the goods are on
  the counter) and it then goes the way of any return (/received, /refunded, the credit note). Only a DELIVERED order;
  one open return at a time; past the days allowed for returns (or with returns off in the app), the owner's alone.
  Named `RET-S<8 hex>-<8 hex>` from the request's key, so the same request sent twice is one return.
- **Handed back** (`POST /orders/:id/handed-back`, permission `payments`): an order paid by hand and then cancelled
  leaves `returnByHandKobo` for the company to return itself. Recorded once, after it reached the customer; a sum at or
  above `twoPeopleAboveKobo` by someone other than whoever cancelled (`cancelledByUid`). The books then move it out of
  "Refunds owed to customers" and out of the till or the bank; the cancelled order's credit note says "Refunded by the
  company".

### The till closed at the end of the day; debt by age, and a reminder by WhatsApp (third audit, F3 to F5)

- **The till** (`GET /till`, `POST /till/close`, `GET /tills`): what each member of staff took in by hand on a Lagos
  day - every `store_payments` record `by: 'ADMIN'` with their `byUid` - less what they handed back (a return's
  `given`, a cancelled order's `handedBack`), by cash, transfer and POS. Nothing new is recorded to work it out. The
  person counts and closes their own day once (`store_tills/<day>_<uid>`): what was expected is worked out at the
  closing and kept beside what was counted, with the difference; a difference needs a reason, and the owner's phone
  is told (`TILL_SHORT`). One's own till is any staff member's; another's, and every till of a day, for those who
  handle money (`payments`).
- **Debt by age** (`GET /credit-ageing`, `traders.read`): every order still owed on credit, by days past its day to
  pay - not yet due, 1-30, 31-60, 61-90, more than 90 - customer by customer, the longest late first, with their
  number. On the admin page each late customer has a WhatsApp link (`wa.me`, a message written ready in the page's
  language) and a call link: nothing is sent by the server, and a customer of the shop alone is reached too.

### The rest of the third audit: the activity log, the check page, account codes, the day in one line, the build (T2, T3, F6, F8, S9, S11, S12)

- **Activity with sums (T2):** `adminAudit` (index.js) keeps every whole-number `...Kobo` a request carried (up to
  six) as `sums`, and the answer's status once it has gone out. The owner's view of a member of staff's activity shows
  the address, the note, the sums, and "Done" or "Refused".
- **The check page shows only part of the customer's name (T3):** the first two letters of each word ("Be••• St•••").
  Whoever holds the paper can compare it; whoever has only a photo of the QR code learns no more than that the paper
  is genuine.
- **Account code (F6):** a shop customer's statement shows `ABCD-1234`, the first eight characters of their record's
  name. The company types it into "Join a shop record" to find that exact record (`why: 'CODE'`, listed first).
  Finding it joins nothing: joining is still done by hand.
- **The day in one line (F8):** once a Lagos day, from 20:00, `DAY_SUMMARY` goes to whoever turned on alerts. It
  gives what came in (by hand and in the app), sales at the counter, overdue credit, and tills closed with a gap.
  `store_ops/state.summaryDay` makes sure it is sent only once.
- **The build (S9, S11, S12):** R8 is on for the Store APK (`store/proguard-rules.pro`). Every GitHub Action is
  pinned to a commit, with its version tag in a comment. The server is installed with `npm ci --omit=dev`, using
  exactly the lockfile's versions (render.yaml, Dockerfile). A service made by hand in Render needs the same Build
  Command set in its dashboard.

### Fourth audit fixes (17 December 2026)

- **The same checkout sent again (K1):** the app sends a `key` (32 hex) for each try at checkout. It keeps the key
  while the goods, total, delivery, code and credit-or-not stay the same. The server claims
  `store_checkout_keys/<sha256(uid:key)>` in a transaction before making the order. A press with a key already
  claimed gets back the order already made (`again: true`): on credit, the same order and no second debt; to pay now,
  the same order and the same Paystack page, with Paystack asked once. A try that made nothing (refused, or Paystack
  would not start) lets go of its key. A claim with no order after a minute (the server stopped half-way) is taken
  again. When no answer comes, the app says that pressing again is safe.
- **The till (K2-K4):** a day's money is asked of Firestore by its time: `store_payments.at`, `store_returns.refundedAt`
  and `store_orders.handedBackAt` (new, written with `handedBack`). Older records, however many, never push today's
  out. One's own day is counted blind: before it is closed, its own reader is told how many payments there were, but
  not how much. A count that does not match is refused without saying by how much, until a reason is given. A closed
  day shows `afterClose`, the money that moved after the closing.
- **Lists that grow (D1-D6):**
  - A member of staff's activity is read newest first (index `admin_logs` uid + at desc; the old way until the index
    is built).
  - Every order owed on credit is read a thousand at a time (`everyWhere`): reminders, the first page, debt by age,
    and the day's line.
  - "Sold lately" is read by time.
  - Every shop record is searched when joining.
  - Debt by age reads customers' records at once (`getAll`).
  - Reports asked for while one reading of the accounts is under way share it. Closing a month always reads afresh.
- **The day's line** counts up to 8 in the evening, as it says, whenever it is sent.
- **A sleeping server** runs the shop's sweep when a request wakes it (at most every five minutes), as it already did
  for the marketplace's.
- **App Check:** the switch already exists (`STORE_APP_CHECK`: not set, `report`, `enforce`). It is the owner's to
  turn on in Render once the app has been tried on a real phone.

### The two apps together (17 December 2026)

- **A dispute of the shop's payment in a shared Paystack account:** the marketplace's webhook hands `charge.dispute.*`
  to the shop first (`storeHooks.dispute` → `store.onDisputeEvent`), as it already did for payments and refunds. A
  dispute of a `STO-...` payment then marks the order (`chargebackOpen`), keeps money from going back while it is
  open, and is listed among the shop's chargebacks. Until now it was filed in `paystack_disputes` as "no order of
  ours". With the shop's own Paystack account, one that strays into the marketplace's is left alone and logged.
- **The shop's notices inside Salog:** Salog registers its phone with `store: true` (`device_tokens.storeNotices`). A
  phone registered before this is registered again, once. The shop's `push()` sends to those phones too, in English,
  with `app: 'salog'`. Salog's messaging service draws them with the shop's code (`Push.show(..., inSalog = true)`, its
  own "Salog Store" channel), and a tap opens the shop inside Salog. An older Salog, which would show them as a
  marketplace order, is never sent them. Signing out of Salog removes its registration, and with it the notices.
- **Who owns the shop:** `STORE_OWNER_EMAILS` (Render environment) names the shop's owners. An admin of Salog not on
  the list is, in the shop, only what `store_staff` makes them. Not set: every admin of Salog, as before.
- **The sweep's reads (final check before main):**
  - Debt reminders read every debt at most once an hour, not on every sweep (Firestore's free reads are 50,000 a day).
  - Notices read more than 90 days ago are found by their age.
  - Checkout keys older than a week are cleared.

### UI and UX pass (17 December 2026)

- **Admin page:**
  - Dates show in the page's language, at Lagos time ("17 Dis, 10:51"). They are written out by the page itself,
    because many phones' browsers have no Hausa dates. Papers keep their English dates.
  - Secondary actions that undo or stop something (cancel an order, put credit on hold, suspend a member of staff,
    remove a line at the counter) are shown in red (`button.quiet.warn`).
  - Cards placed one after another on a page do not touch.
  - The counter's "−" and "+" are 44px buttons.
  - The order search takes the width it has.
  - A row of chips that runs past the edge fades there until slid to its end (`.chips.fadeend`).
  - The settings page opens with a row of its parts, which stays at the top as the page is read.
- **Store app:**
  - Every way out of the shop's top bar, the basket, the product page's back button and the search's "clear" are
    48dp (they were 32-42dp).
  - The quantity stepper's buttons are the 48dp its comment always said.
  - Tiles' add button and stepper are 40dp.
  - The bell shows how many notices are unread.
  - "Cancel order" in the confirmation is in the error colour.
- **Quiet pages:**
  - An explanation longer than a line shows its first sentence and keeps the rest under "More" (`brief()` in `el()`),
    or folds whole under "About this".
  - The server's warning is one line, with "More" and a way to Settings.
  - The settings page folds each part to its title (the first open), so it is read a part at a time; the row at the
    top opens and goes to any part. It is a quarter of its former length.
- **Everything in its group:**
  - The page's places are grouped under names, in the side bar and in a phone's "More": Daily work (orders, selling,
    goods), Customers (traders, service), Money (report, books) and Shop (settings).
  - The settings are in six groups: Shop (the shop, company profile and papers, VAT, the Salog Store app, in the
    Salog app), Delivery (collecting, our own delivery, GIG), Credit (credit, paying it off), Returns and service,
    Team and security (staff, approvals, security of money), and Server (the server, old evidence). The row at the
    top goes to a group.
  - The day's tills are also among the books ("Tills"), with the rest of the money.

### A phone number for every account (17 December 2026)

- **Sign-up:** `POST /api/auth/signup` requires `phone`, a Nigerian mobile number (`nigerianMobile`: kept as 0 and ten
  digits, e.g. `08031234567`). It is written to `users/{uid}/private/profile.phone`, which only the person and the
  server can read, before the account is made, like the pending profile. It is never on the public profile. If the
  account is certainly not made, it is removed again.
- **Store app sign-up:** the Store app now makes its accounts on the server too (`app: 'store'`, with no @username),
  asking for name, phone, e-mail and password. Until now it made them on the phone (`createUserWithEmailAndPassword`),
  past the company's "pause new accounts" switch.
- **GET /api/store/me:** for a buyer who has not given the shop a number, fills `profile.phone` from the private
  profile, so checkout and the profile show it filled in. It becomes the shop's only once the buyer saves it, and the
  usual checks apply (one number, one person).
- **Accounts made before this:** `POST /api/account/phone` adds or changes one's number. The Salog app asks an
  account with no number for one after signing in (`PhonePrompt`); "Later" puts the question off for a day.
- **Login:** still by e-mail and password. No SMS is sent; the number is not verified.

### The account page, rebuilt (17 December 2026)

- **Laid out as the large shopping apps lay theirs out.** At the top is who this is: a round mark, the shop's name,
  the e-mail, the phone number, the market and state, and "Edit details". A line asks for the shop details when the
  name or number is missing.
- **Credit is one card.** It shows first what can still be taken (large), then how much of the limit is used (a bar,
  red when a payment is overdue), the days to pay, "Pay what I owe" (to Orders) and the credit statement. A request
  that is pending, refused or on hold is shown as a coloured word and a line.
- **The rest is in named groups of plain lines**, each with an icon and at least 48dp tall:
  - Activity: my orders, notifications, money returned, help and complaints.
  - Settings: the language, as a line with its value opening a choice of three; for the company's own people, new
    order alerts as a switch.
  - Contact the shop: call and WhatsApp, with the numbers.
  - Account: privacy, sign out, delete (last, in red).
- **Editing the shop details is a page of its own.** Each field says what it is for. The phone number is checked as a
  Nigerian mobile number and kept as 0 and ten digits. The state is chosen from the list of states. The one button,
  Save, is always at the foot.
- **Asking for credit is a page of its own.** It explains what the request is, asks about the business (with a
  count of up to 500 characters), and points to the shop details first when they are missing.
- **Back** closes these pages before it leaves the account page.


## "Pay what I owe" goes to paying (Dec 2026)

Found on a real phone: the account page's "Pay what I owe" opened the list of orders, where the buyer had to find
each debt themselves. It now opens its own page (`Screen.OwedPage`), fed by `GET /api/store/owed`: every order of
this buyer still owed on credit, however old (the orders list stops at the last 50), the one due first at the top,
with the total. Each has its own "Pay ₦…" button that starts the payment at once (`/orders/:id/repay`, the whole
remainder) and opens Paystack; "Pay a part or see the order" opens the order page. On coming back, the payment
just started is checked with Paystack (`verify` with its reference) and the list read again. Test: STORE-79.

## One payment towards everything owed (Dec 2026) - replaces the per-order "Pay what I owe" page above

Asked by the owner: the trader should not pick orders and pay them one by one. "Pay what I owe" now starts ONE payment:
"Pay all · ₦X" (one press, no typing) or "Pay a part" (one amount field). `POST /api/store/owed/pay` names it
`STO-DEBT-<16 hex>` and writes `store_debt_starts/<ref>` {buyerId} before Paystack is asked. Nothing is counted then.

When Paystack confirms (webhook, or `POST /api/store/owed/verify` on coming back), `onDebtPaid` spreads the money in ONE
transaction over what is owed AT THAT MOMENT: the order whose day to pay came first is paid first (then the one taken
first), until the money is used up (`spread`). An order at its last allowed part (MAX_PAYMENTS) takes a part only if it
settles it. Each part becomes an ordinary payment on its order (creditPayments entry with `of: <ref>`) with its own
record `store_payments/<order>-R<hex>` {paystackRef} - so cancelling an order, returns, the books, receipts and the
reconciliation work as before; a part sent back on cancelling is refunded out of the whole Paystack payment
(`paystackRef`). The whole payment has its own record `store_payments/<ref>` {debt, parts}: what it brought beyond what
was owed then (e.g. the shop took cash meanwhile) is given back (returnPayment). Told twice, counted once.

Paystack itself refuses a wrong amount: a card is charged exactly the amount; a "Pay with Transfer" of the wrong amount
is refunded by Paystack and never confirmed - nothing changes here.

The shop: "Receive a payment" on a trader's card (permission `payments`) - `POST /api/admin/store/buyers/:uid/receive`
{amountKobo, method, reference, note, key}; with `preview: true` it answers how it would be spread and writes nothing.
Spread the same way; each part is a HAND-<order>-<key> record (the till counts them), counted once per key
(`store_debt_entries`). Tests STORE-80, 81, 82.

### Its one receipt (Dec 2026)

One payment towards everything owed = ONE receipt (`store_debt_receipts/<STO-DEBT-…>`), written in the payment's own
transaction with things as they stood: every order owed then (invoice, goods, owed before, paid now, left), the totals
(owed before, amount paid, still owed), what is being returned if it brought too much, how it came. Numbered after, in
the same RCT- row as every receipt (`numberDebtReceipt`), and the parts on the orders get THAT number (numberDocs leaves
parts with `of` alone), so one payment uses one number. The statement shows it as one line. The app: "See the receipt"
after paying, "My payments" (list), PDF/picture like every paper. Admin: the receipt opens right after "Receive a
payment"; "Receipts" on a trader's card. Its QR leads to the check page ("Payment received"). Test STORE-83.

## Fifth audit (17 Dec 2026, evening) - debt payments and the account page

- Seeing how a shop payment would be spread is now `GET /api/admin/store/buyers/:uid/receive-preview?amountKobo=`: it
  was the saving route with `preview: true`, and so every keystroke's preview was written to the admin log.
- The "Receive a payment" sheet checked the amount against what the trader's card said was owed, which can be out of
  date; it now takes what the server answered with the preview (the server checks again when saving).
- A receipt taken at the shop names who took it (the staff member's name; none for the owner).
- "Debt payments and receipts" on the app's account page (Activity), for anyone who has or had credit; "Receipts" on a
  trader's card only for such traders (not for one still asking).
- STORE-84: forty made-up runs of one trader's debts (payments of everything owed in the app and at the shop, payments
  on one order, told twice, too much, orders cancelled), checking after every step that what the trader is said to owe
  is what their orders have left, that each order's payments are its payment records, and that no receipt number is
  given twice.

## The shop's front, again (18 Dec 2026)

Asked by the owner: the Home of Salog Store laid out as the large shopping apps do theirs. Changes, all from the
shop's own data:
- The coloured top is compact: the shop's mark and name, and under the name where this buyer's goods go ("Kai wa
  Kano", from their own details; tapping it opens the account), the bell; the search box right under it.
- A trader with credit sees it first, in one short card: what they may still take, what they owe, a "Pay" button
  (straight to "Pay what I owe"); red when something is overdue; "on hold" when it is.
- What the shop offers is one quiet line with small icons, not a row of chips.
- Categories are rounded squares with a picture of one of their own goods already on the phone (else the letter).
- Goods: a thin edge round each tile; "Only N left" when the shop's own count is low; a "back to the top" button
  once far down a long list (on every list of goods).
- (18 Dec, after the owner's screenshots) A shelf of ONE product left half the screen empty: it is now one wide line
  (picture left, name, price and what it buys, the basket on the right). Shelves of more are smaller tiles (138dp,
  smaller type, a 34dp "+" and stepper), so two and part of a third show and the finger knows there is more.

## Checkout, again (18 Dec 2026, from the owner's screenshots)

- The order comes first and short: the pictures of the goods, how many, what they come to; the lines on a tap.
- Who is ordering, when known, is one line with "Change" - the fields only when something is missing.
- Each way to receive the goods shows what it costs on the right: "Free" to collect; "from ₦X" to the buyer's state
  from the shop's own prices (a heavy order pays more: once priced, the exact fee); GIG once priced.
- The state is a field like the others (its name above, the value, an arrow) - not a bare button reading "Yobe".
- Address fields say what to write ("Street address, shop or landmark"), two lines.
- The discount code is folded away behind "Have a discount code?".
- The summary: goods, delivery ("After the address" until it can be priced), discount, total.
- The button is never a grey box that only says what is missing: it reads "Continue" (or "Pay ₦X" once priced), and
  pressing it with something missing says what, in red beside the total, and marks the empty address.
## Returns, made plain (18 Dec 2026)

The owner found returns hard to follow, as buyer and as admin. Nothing about the money changed (who decides, how it
goes back, the limits); what changed is how each step is shown and asked:
- App, the order's page: a return is a card with its four steps (Asked, Approved, Goods back, Money back) as dots,
  and one box saying what to do now. Approved: where to bring the goods (the shop's own address), call/WhatsApp, and
  two plain buttons - "I brought them to the shop" / "I sent them by a carrier" (then carrier and waybill). Money:
  how much, and which way it comes (to the card or account paid with; handed back by the shop; or off the debt).
  "Return goods" shows only when no return is open, with a line saying what it is for.
- App, asking for a return: "How it works" in four short steps at the top.
- Admin, each return: the same four steps, and a "Next" box saying, in plain words, the one thing to do now.
- Admin, "The goods are back": three numbered questions - their state (two cards: fit to sell / damaged), how much
  (quick choices: the goods; goods and delivery), which way (only when paid by Paystack) - and, before saving, "What
  will happen" in one or two lines.

## Orders, made plain (18 Dec 2026)

The same pattern as returns, for orders: four steps (Ordered, Preparing, On the way / Ready, Delivered / Collected)
as dots, and one plain line of what happens next.
- App, the order's page: under the total; "Need help with this order?" heads the return and report buttons, and the
  report button says what it is for (not arrived, late, bill wrong).
- Admin, each order card: the same steps (not for counter sales) and a "Next" box naming the button to press -
  "Start preparing", "Sent out" (with the waybill), "Ready to collect", "Delivered"/"Collected", "Record payment"
  for what is still owed, "Money handed back" for a cancelled order paid outside the app.

## Lists that are easy to run (18 Dec 2026, from the owner's screenshot of Orders)

The owner found the admin's Orders hard to run: it opened on "To prepare" (often empty), "All" was the last of ten
chips off the side of the screen, and the counts above repeated the chips. Now, on every list page:
- Orders open on ALL. Four views are always in sight - All, To act on (to prepare + being prepared + ready to collect,
  newest first), Owed, Returns - and every other state is in one "Status…" list.
- Above them, only what is waiting for someone, as short links ("3 to prepare", "1 debt overdue"); "Nothing is
  waiting for you" when nothing is. The big count cards are gone (Orders and Customer service).
- Customer service: Open, Overdue, Reported, Returns in sight; the rest under "More…".
- Traders: the first visit opens on the requests if there are any, else on those who have credit.
- App, My orders: All / Ongoing / Finished.

## The other admin pages, made plain (18 Dec 2026)

From a page-by-page look at every admin page on a phone:
- "Waiting for you" shows at most three links, the urgent first, the rest behind "+N".
- Customer service: the refresh is a small ↻ by the title; the days and "Only mine" are folded behind "Filter" (open,
  and marked, when one is in use).
- Books: the two days show the period being shown (they were empty while the page showed a period); changing either
  shows the new one at once (no "Show" button); the two CSV files are in one "Export…" list; the parts wrap instead of
  running off the screen; the accounts' names are said in Hausa on a Hausa page (papers and CSV keep English).
- Stock: one list, a line a product (name, cost and value under it, how many on the right, red at none), with a
  search; a tap gives "Change stock" and "Cost price and VAT" (it was a big card with two buttons per product).
- A ticket: who it is, then one line of how long it has waited and by when to answer; the order, the times and the
  counts behind "Details". "Escalate" was "Ɗaga" in Hausa, which said nothing: it is "Make it urgent".
- An explanation that is all detail folds behind a small ⓘ, not the word "Bayani" repeated down the page.
- Report: the figures wrap in rows of two on a phone instead of running off to the side.
- (second look) Goods' and Traders' views wrap instead of hiding "Not on sale" / "On hold" off the side; Customer
  service's ↻ sits on the title's line.

## A trader of the app buying at the counter (18 Dec 2026)

Found by the owner: a trader who has the app and comes to the shop to buy, paying there, could not be chosen - the
sale was the shop's own (a name and a phone at most), and so not in the trader's orders, receipts or "buy again".
Now the counter's "paid now" has the same "find by phone" as a sale on credit (optional): `POST counter-sale` with
`{ buyerId }` puts the sale on that trader's account (buyer's name, shop, phone from their record; its payment record
carries them too), and they are told in the app ("Bought at the shop ... with its receipt. If you did not buy these
goods, contact the shop"). Without a trader it is as before. Test STORE-85.

## Finding a customer by name, shop, phone or email; a number on record is noticed (18 Dec 2026)

Asked by the owner: a customer is found not by a phone number alone. One box ("Name, shop, phone or email"), at the
counter and on Traders, asks `GET /api/admin/store/buyers?q=`:
- a number (however written: 0803..., 234..., +234...) - the app trader's phone, or any of a shop customer's numbers;
- an email (any case);
- words: each word typed begins a word of the name or the shop's name ("mus tex" finds Musa Textiles); ɗ ƙ ɓ ƴ read
  as d k b y, so "danjuma" finds Ɗanjuma. Firestore has no search of words, so a short list of every customer's names
  is read at most once a minute; a number and an email are asked fresh every time.
Records joined to an app account are never offered. At most 20 answers. `?phone=` still answers as before.

The sale left as the shop's own cannot be moved to a customer later, so at the counter a number written by hand in
"Or just write a name and a phone" that is someone's on record is noticed at once: "This number is on record: <shop> ·
app trader / shop customer" - [Put the sale on their account] [No, leave it]. Test STORE-86.

## Seventh look over the whole shop (18 Dec 2026)

- A paid sale at the counter is refused for a shop record already joined to an app account (as a sale on credit
  already was), and for an account being deleted. STORE-85.
- The app is told an order was bought at the counter (`channel: 'COUNTER'` in the buyer's order): it shows "Bought at
  the shop and taken there" in place of the four steps of a journey that never happened, no "Delivery: Free" line and
  no "Collect from the shop:" with no address; its word is "Bought at the shop", and an order collected from the shop
  says "Collected" (as its steps do), not "Delivered".
- Admin chargebacks: Paystack's states in words ("waiting for our answer"), not `awaiting-merchant-feedback`.
- The customer finder's hint is short enough to read on a phone ("Name, phone or email").
- The app's credit-note buttons in Hausa too.

## The app looked over, and held to the server's answers (18 Dec 2026)

- THE APP AND THE SERVER HELD TO ONE ANSWER. `storecore/src/test/resources/contract/store-answers.json` is what the
  server really answers (an order on credit, an order bought at the counter, the trader's details). The app's test
  `StoreAnswersTest` reads it with the app's own reading (Api.order, Api.me, now internal); the server's test STORE-87
  fails the day its answers stop having that copy's shape (`WRITE_CONTRACT=1 npm test` makes the copy again).
  Every route the app calls was also checked to exist on the server, and every name it reads to be sent by it.
- Paying (both apps): a frame inside Paystack's page is no longer stopped. The window lets the page itself go nowhere
  but Paystack, but the same rule was also asked of the frames inside it, where a card's bank shows its own 3-D Secure
  check from its own address - a payment needing that check could hang there. The page itself is still held to Paystack.
- An order's history said "Delivered" for a counter sale and for an order collected from the shop; it says "Bought at
  the shop" and "Collected", as its word at the top does (orderWord, now in Core.kt, tested).

## The shop on the web (18 Dec 2026)

Asked by the owner: can people searching in a browser find the shop's goods? They could not - the goods were inside the
app only, behind a sign-in, with no page of their own and no place in the sitemap. Now (prices shown, as the owner chose):
- `GET /shop/p/<id>`: a public page for each product for sale - its pictures, the price of one ("₦50,000 a bag"), the
  price it was, the lower prices for more ("10 bags or more: ₦48,000 a bag"), what a pack holds, the least order, sizes
  and colours, in stock or sold out (never how many), the description; schema.org Product data (price in NGN,
  availability) so a search engine can show the price; a button that opens the app on that product
  (`intent://product/<id>#Intent;scheme=salogstore;package=com.salog.store;end` - Google Play for it on a phone without it).
- `GET /shop`: every product for sale, 48 to a page, newest first, by category (`?c=`), with the lowest price for more.
- English, and Hausa at `?lang=ha` (each page names the other with hreflang). Never shown: a product switched off or with
  no price (404), the cost price, the number in stock.
- In the sitemap (index.js asks `store.shopPaths()`), and "Allow: /shop" in robots.txt.
- The app: a "Send to someone" button on a product's page shares its title, price and the page's address.
- Also: the search box's clear button was named "Share" in Hausa; it is "Goge".
Test STORE-88; StoreAnswersTest (the page's address). The owner must add the site in Google Search Console for Google
to read it sooner; how high it shows is Google's to decide.

## The shop, named on salogapp.com (19 Dec 2026)

The public website said nothing of the Salog Store and led nowhere near its pages. Now: "Shop" in its top links, a short
section "Salog Store: goods for your shop" (what the shop's pages show; ordering is in the app) with "See the goods" and
"Duba kaya a Hausa", and "Salog Store" in its footer - all to https://api.salogapp.com/shop. Its own address
(shop.salogapp.com) would cost the owner a third custom domain on Render; left for later, when only these links change.

## salogapp.com brought up to date (19 Dec 2026)

Asked by the owner: the website done properly. What it lacked, and what it has now:
- In Hausa: `ha.html`, the same page in Hausa (both made from one layout, so they cannot drift), each naming the other
  (hreflang, and a language link in the top bar and footer).
- Its sections lost their side margins (a `padding: X 0` over `.wrap`), so on a phone the text ran to the screen's
  edge; now only the top and bottom are set.
- The "Get the app" buttons led nowhere (Salog is not yet on Google Play): the first button now goes to the Salog Store,
  which works, and a line says the app is on its way to Google Play (to become a link to the listing then).
- The Salog Store in its own section: prices in the open, less for more, delivered or collected, credit for traders
  (ask in the app; buy within the limit; pay by the due date, at once or in parts), an invoice and receipts per order.
- Questions (five, answered from what the apps really do), and a closing "write to us".
- For search engines: canonical and language links, Open Graph, Organization data, `robots.txt` and `sitemap.xml`
  (naming the shop's sitemap too), and a `404.html`. A "skip to content" link and an ordered list for the three steps.
- Privacy and Terms pages: "Salog Store" in their top links.

## App controls, both apps (19 Dec 2026)

Asked by the owner: full control of each app. What there already was, and what was added.

Salog (admin page, "App controls"; app_settings/home_config, which every phone listens to):
- Already: tabs shown or not (hiding Create post / Chat also refuses new posts / new conversations in firestore.rules),
  maintenance (stops new money moving), pauses for uploads, new groups, Pages, listings, accounts, push, tighter rate
  limits, blocked addresses, a banner, a forced update.
- New, **the whole app closed** (`app_closed`, `closed_message`): every phone shows a closing screen with the message
  (MainApp and AuthWrapper, after the forced-update check); `auth()` refuses everyone but an admin (503 app_closed),
  except deleting one's account, forgetting a push token, and asking how a payment already under way ended; the rules
  refuse new posts and chat messages. The Salog Store's routes and Paystack's webhooks do not pass through `auth()`.
- New, **chat messages paused** (`chat_paused`, in every kind of chat: people, Pages, groups - firestore.rules) and
  **new comments paused** (`comments_paused`, both comment routes). The phones say so in a line at the top.
- The Salog Store's row in Salog already had its switch (the shop's own settings, "Show our goods in Salog's
  marketplace"); it is now under the shop's "App controls".
Tests: admin-private-data AC-1..5, rules-tests AC-1..3, HomeConfigControlsTest.

Salog Store (admin page, Settings, a new first group "App controls"):
- Open or closed, with its note - and now the app SAYS it at once, at the top of its front page, and takes nothing
  into the basket while closed (it was said first at the checkout, after the basket was filled).
- New, a **notice at the top of the app** (`notice`, up to 200 letters; '' = none).
- The oldest app that may be used, and the shop's goods in the Salog app, moved here from elsewhere in Settings.

## Salog's admin page in Hausa (19 Dec 2026)

Asked by the owner. The page (functions/admin.html) was English only. Now a "Hausa / English" button at the top and on
the sign-in card (kept on that device). Rather than rewrite every one of its ~1,700 lines - each a chance to break a
page that moves money - the English stays in the code, and with Hausa chosen a short script at the top puts every text
the page shows into Hausa as it appears (a MutationObserver over the page: text, placeholder, title, aria-label), from
one list: HA_WORDS, 588 whole texts, and HA_STARTS, 76 beginnings for lines put together from parts ("Waiting for
review (3)"). Not in the list, and so left as they are: names, numbers, people's own words, and a few lines whose
words are put together around a number in the middle. Typed values are never touched (inputs and text areas).

## Last things before opening (21 Dec 2026)

- A chargeback on one payment towards what was owed, spread over several orders, is now marked on every order it
  paid (`orderIds` on the chargeback; each order holds back a return's money while it is open), and its outcome is
  written on each. It was marked on the first order only. STORE-89.
- Android App Links: a product's web page (https://api.salogapp.com/shop/p/<id>) opens in the Salog Store app on
  that product, once Android has verified the app: `/.well-known/assetlinks.json` names `com.salog.store` with the
  fingerprint(s) in `STORE_ANDROID_CERT_SHA256` (404 until set). Tests AL-1..3, StoreAnswersTest.
- `design/kafin-budewa-salog-store.md`: the owner's own steps before opening (Render, Paystack Test Mode, Play,
  security, Firestore backups, terms, search), in Hausa. The terms of sale, credit and privacy are drafted for a
  lawyer's review in a separate document, not published.

## A product's page, and "Buy now" (21 Dec 2026)

Asked by the owner, with screenshots: the page needed a better look and use, and a way to buy one thing without first
putting it in the basket.
- One card for what it is and what it costs: the NAME first (it was under the price), then the price of one at the
  quantity chosen (in the brand colour; "Price for 10 bags - one alone is ₦120,000" when buying more lowered it), then
  stock and category, and what the pack holds as short lines under a rule (it was a card of its own). The price of one
  piece follows the quantity chosen.
- "Buy more, pay less": each row is tapped to choose that quantity; the row that applies is marked; each says what it
  saves on the price of one ("save 83%"); "Add 9 more and each costs ₦20,000" has its own [Add 9] button.
- The foot: the stepper and what the quantity comes to (with "You save ₦…" when a lower price applies), then two
  buttons side by side - **Add to basket** (or Update basket) and **Buy now**. Buy now opens the checkout for that one
  line alone (`Screen.BuyNow(line)` -> `CheckoutScreen(state, only = line)`, titled "Buy now"); the basket is neither
  used nor emptied by it. Sold out / shop closed: one disabled button saying so.
- Admin: a lower price under half the price of one (₦20,000 for ₦120,000 - the case in the owner's screenshot) is
  said once when saving the product, and saved on a second press: far more often a missing digit than an offer.

## Abubuwan da suka rage (21 Dec 2026) - branch store/more, a kan PR #54

- **Sanar da ni idan ya dawo:** kaya da suka ƙare suna da maɓalli "Sanar da ni idan ya dawo" (`POST /api/store/products/:id/wait`). Sweep (`stockNews`) yana sanar da masu jira sau ɗaya (`BACK_IN_STOCK`, taɓawa tana buɗe kayan) sannan ya goge jiran. Admin > Kaya: "N suna jira" a kan kowane kaya, da zaɓin "Masu jira".
- **Ƙarancin kaya:** `LOW_STOCK` ga admins (store_alerts) sau ɗaya idan stock < minQty×3; ana sake shiryawa bayan an cika.
- **Kayan da na ajiye:** zuciya a shafin kaya; Asusu > "Kayan da na ajiye" (`/api/store/saved`, iyaka 200). Ana gogewa tare da asusu.
- **Jerin farashi:** zaɓin Sababbi / Mafi arha / Mafi tsada a jerin kaya da bincike (`?sort=`; Catalogue a waya yana bin ƙa'ida ɗaya).
- **Nuna yawan kaya:** Settings `stockShow` EXACT | FEW | HIDDEN (`stockWords`, `fewLeft` a Core.kt; StockWordsTest).
- **Sharuɗɗan bashi:** Settings `credit.terms`; app yana nuna su gaba ɗaya da akwatin amincewa; buƙata tana ɗauke da `termsVersion` (sha256), ana ajiye kalmomin a `store_credit_terms/<version>`.
- **Biya idan an zo ɗauka:** Settings `pickup.payLater` + `holdHours` (1–168). Oda AWAITING_PAYMENT `payAtPickup`, ba a ware kaya sai an biya ("An biya da hannu"); verify ba ya tambayar Paystack a kanta.
- **Duba ingancin shafin kaya:** Admin > Kaya > "Yana buƙatar dubawa": babu hoto, bayani < 20 haruffa, babu rukuni, farashin yawa ƙasa da rabi.
- **Ƙididdiga:** firebase-analytics a storecore: view_item, add_to_cart, begin_checkout, purchase (sau ɗaya kowace oda a waya). Babu bayanan mutum; Salog Store ba ya karɓar advertising ID (manifest).
- Gwaje-gwaje: STORE-90..94; route count 144.

## Duba hoto a cikakken allo (21 Dec 2026) - branch store/zoom

- Taɓa hoton kaya a shafinsa yana buɗe `ImageViewer` (ui/ImageViewer.kt): hoto gaba ɗaya (Fit, ba a yanke shi ba) a kan baƙin bango.
- Yatsu biyu: zuƙowa 1×–5×. Taɓa sau biyu: zuƙo a wurin da aka taɓa (sake taɓawa: komawa). Yatsa ɗaya yana jan hoton idan an zuƙo.
- Gogawa zuwa hoto na gaba idan ba a zuƙo ba, ko idan hoton ya kai gefensa. Ƙananan hotuna a ƙasa don tsallakawa; ana farawa daga hoton da ke nuna.
- Taɓa sau ɗaya yana ɓoye/nuna maɓallin rufewa da lambar hoto; maɓallin baya na waya yana rufewa.

## Bayanan mutum (21 Dec 2026) - branch store/profile

- **Sunan mutum a app:** "Cikakken sunanka" a Bayanan shago (dole, aƙalla haruffa 2), ana aika `name` a `PUT /api/store/me`; app tsoho da bai aika ba, sunan da aka ajiye ba ya canjawa. Asusu yana nuna sunan mutum sama, sunan shago ƙasa. Checkout yana cika suna da sunan mutum (ko na shago idan babu).
- Admin yana samun ɗan kasuwar app da sunansa (bincike ya riga ya duba `name`), kuma rasit na kanta yana da sunansa.
- **Haɗa rikodi:** idan aka haɗa rikodin shago da asusun app, abin da asusun app bai rubuta ba (suna, sunan shago, kasuwa, jiha, adireshi) ana ɗauka daga rikodin shago; ba a rubuta a kan abin da ke akwai.
- **Mutum ɗaya, iyaka ɗaya - asusun app biyu:** ba a ba asusun app bashi idan wani asusun app da lamba ɗaya (ko da an rubuta ta daban) yana da bashi ko ana binsa.
- Gwaji: STORE-95.

### Bincike na biyu a kan bayanan mutum (21 Dec 2026, a cikin PR #57)

- **Lamba:** abin da aka rubuta yanzu (a app, a kanta, a checkout) dole lambar wayar Najeriya ce (`mobileOf`, ƙa'ida ɗaya da `Api.nigerianMobile` a app). A da server yana karɓar kowane lamba 10–13 kuma yana yanke ta zuwa 10, don haka lambar ƙasar waje ko kuskure tana zama "lambar" wani. Lambobin da aka riga aka ajiye ana karanta su kamar da (`phoneOf`).
- **Checkout yana ajiye wanda ya saya:** suna da lambar da aka rubuta a checkout suna shiga rikodin ɗan kasuwa idan babu (mai saye na farko da bai taɓa buɗe Bayanan shago ba), ba a rubutawa a kan abin da ke akwai, ba a ɗaukar lambar da shago ke riƙe wa wani, ba a yin rikodi a lokacin goge asusu.
- **Sunan Salog:** idan ɗan kasuwa bai rubuta suna ba, ana ba shi sunan asusunsa na Salog (fullName/displayName) ya gani ya ajiye, kamar yadda ake yi da lambarsa.
- **Lambar da rikodinta ya ɓace:** lambar da aka riƙe wa rikodin da aka goge ta zama a sake, a Bayanan shago, a gyaran abokin ciniki da a haɗa rikodi.
- **Mai bashi ya canza bayanansa:** idan ɗan kasuwa mai bashi (ko ana binsa) ya canza suna, sunan shago ko lamba, ana ajiye na da a `profileWas` (10 na ƙarshe), ana aika `TRADER_DETAILS_CHANGED` ga admins, admin yana gani a katin ɗan kasuwa; app yana faɗa masa kafin ya ajiye.
- Ajiye bayanai ba ya goge email ɗin da ke akwai idan buƙatar ba ta zo da email ba.
- Gwaji: STORE-96 (da gwajin mutation 4).

### Bincike na uku a kan bayanan mutum (21 Dec 2026, a cikin PR #57)

- **Suna layi ɗaya mai tsabta (`textOf`, `isName`):** ana cire layin-sabo, haruffan sarrafawa, da haruffan da ba a gani ko masu juya rubutu (U+202E da sauransu: suna da ke karantuwa daban a rasit da a jeri), da sararin da ya yi yawa. Sunan mutum dole ya ƙunshi harafi (kowane yare, har da Hausa); "12345" ko "!!" ba suna ba ne. A app, a checkout, a kanta (abokin ciniki da mai sayen kai-tsaye).
- **Kama irin suna da haruffan Hausa:** `wordsOf` (abokan cinikin shago da za su iya zama mutum ɗaya) a da yana cire ɗ/ƙ/ɓ ("Ɗanjuma" ya zama "anjuma"); yanzu kamar binciken suna: ɗ→d, ƙ→k, ɓ→b, ƴ→y, ridda tana haɗa kalma ("Sa'adu" = "Saadu").
- **Ana samun suna nan take:** jerin sunaye (na minti ɗaya) ana sake karanta shi idan an rubuta suna (Bayanan shago, checkout, abokin ciniki, haɗa rikodi).
- **Asusun da ake gogewa ba ya samun sabon abu:** bayan shago ya yi nasa ɓangaren goge asusu, app da har yanzu yake a buɗe ba zai iya rubuta Bayanan shago, ajiye kaya ko "sanar da ni" ba (409): a da Bayanan shago yana sake yin rikodin da zai wuce mutumin ko ya maye gurbin wanda aka ajiye gefe.
- **`detailsSaved` a GET /me:** app yana sanin ko shago yana da bayanan da kansa (abin da ake nunawa daga Salog tayi ne kawai), don haka "Kammala bayanan shagonka" da neman bashi suna jira har an ajiye. A da, lambar da aka nuna daga Salog tana sa app ya ɗauka an gama, sai server ya ce "First tell us about your shop".
- Gwaji: STORE-97 (gwajin mutation 5), StoreAnswersTest.

### Bincike na huɗu a kan bayanan mutum (21 Dec 2026, a cikin PR #57) - hanyoyin keta "mutum ɗaya, iyaka ɗaya"

- **Haɗa rikodi ba ya ɗage dakatarwa:** idan ɗaya daga cikin rikodin biyu an dakatar da bashinsa (SUSPENDED), wanda aka haɗa yana nan a dakatar; ana ɗage shi a Bashi. A da haɗawa yana mayar da shi APPROVED, don haka ma'aikaci zai iya ɗage dakatarwa ta hanyar haɗawa. Admin yana nuna "bashinsa yana nan a dakatar".
- **Haɗa rikodi kusa da wani asusun app mai bashi:** ana ƙin haɗawa idan wani asusun app da ɗaya daga cikin lambobin rikodin biyu yana da bashi ko ana binsa (kamar ba da bashi).
- **Mai bashi ba zai koma lambar wani mai bashi ba** a Bayanan shago (409). Wanda ba shi da bashi zai iya, amma sai ba za a ba shi bashi kusa da ɗayan ba.
- **Sanarwar canjin bayanai:** ana ajiye kowane canji, amma ana sanar da admin sau ɗaya cikin awa shida.
- **Ba da bashi:** lambar da aka riƙe wa rikodin da aka goge ba ta hana ba da bashi.
- **"+234 0803...":** app da server suna karɓar lambar da aka rubuta da 234 da 0 tare.
- Gwaji: STORE-98 (gwajin mutation 5), StoreAnswersTest.
- **Abin da na bari da gangan:** gasar buƙatu biyu a lokaci ɗaya (ɗan kasuwar app yana ajiye lamba X a daidai lokacin da ma'aikaci ke yin abokin ciniki da lamba X) har yanzu tana yiwuwa a cikin 'yan millisecond, domin lambar ɗan kasuwar app ba a kulle ta ba. Rufe ta yana buƙatar kulle lambobin app ma; sanarwar admin da `alike` suna nuna irin wannan.

### Mutum ɗaya, rikodi ɗaya: daga shago zuwa app, da daga app zuwa shago (21 Dec 2026, a cikin PR #57)

**Daga shago zuwa app** (ya saya a kanta, daga baya ya buɗe app):
- A da, idan ya rubuta lambarsa a app, sai a ce "ba za a iya amfani da ita ba" kawai. Ba a ajiye komai ba, kuma shago bai san haka ya faru ba. Yanzu sauran bayanansa ana ajiye su (ban da lambar). Asusunsa yana samun `joinAsk`, kuma admin yana samun sanarwar `JOIN_ASKED`, sau ɗaya a rana. A admin akwai shafin 'Yan kasuwa > "Masu neman haɗawa", da maɓallan "Duba ka haɗa" da "Ba mutum ɗaya ba ne". A app kuma Asusu yana nuna "Ana haɗa rikodinka na shago".
- **Haɗawa yana kai rasit ɗin biyan bashi** (`store_debt_receipts`) asusun app ma. A da ba a kai su ba: rasit ɗinsa na lokacin shago suna nan a rikodin da aka rufe, bai iya ganinsu a app ba.
- **Nema da tsohuwar lamba ko lambar asusu** ("ABCD-1234" da ke kan takardar bayanin asusu) a kanta da 'Yan kasuwa yanzu yana kaiwa asusun app da aka haɗa. A da lambar asusu ba ta aiki a wajen nema kwata-kwata.

**Daga app zuwa shago** (yana amfani da app, ya zo kanta):
- **Sayarwa a kanta da lambar da aka sani:** idan mai karɓar kuɗi ya rubuta lambar ɗan kasuwa ba tare da ya zaɓe shi ba, ana tambaya (409, tare da `customer`): "a saka a asusunsa?" ko "sayarwa ga baƙo" (`walkIn`). A da sayarwar tana zama ta baƙo, don haka sayayyarsa tana rabuwa gida biyu.
- **Sabon abokin cinikin shago mai suna irin na wani** (ɗan kasuwar app ko na shago), da wata lambar daban: ana nuna su da farko (409, tare da `alike`). Ana iya zaɓar "Shi ne" ko "Wani ne daban" (`confirmNew`).
- Gwaji: STORE-99 (gwajin mutation 6); STORE-65/68/13/33 an sabunta su.
- **Abin da ya rage:** sayarwar baƙo da aka riga aka yi kafin wannan gyara, da lambar wani, ba a haɗa su da asusunsa ba. Haɗa su da hannu yana buƙatar wani sabon fasali.

### Rayuwar mutum ɗaya gaba ɗaya (21 Dec 2026, a cikin PR #57)

- **Goge asusu bayan haɗawa (sirri):** a da, rikodin shago da aka haɗa (`joinedTo`) yana ci gaba da riƙe suna, sunan shago, lambobi da adireshi bayan mutum ya goge asusunsa, kuma kullen lambobinsa yana nan. Yanzu `accountGone` yana goge waɗannan bayanai daga rikodin (rikodin yana nan don littattafai, `erased`), sannan ya saki lambobinsa.
- **Suna mai kama da na abokin cinikin shago, da wata lamba:** bayan ɗan kasuwar app ya ajiye bayanansa, idan sunansa da sunan shagonsa suna da kalmomi biyu ko fiye iri ɗaya da na rikodin shago, yana bayyana a "Masu neman haɗawa" a matsayin "mai yiwuwa mutum ɗaya ne" (`maybeSame`). Ba a aika sanarwa (alama ce kawai). Idan aka zaɓi "Ba mutum ɗaya ba ne", ba za a sake nuna wannan rikodin ba (`notSameAs`).
- **Sayarwar baƙo da lambarsa:** `GET/POST /api/admin/store/buyers/:uid/walk-ins` yana jera sayarwar kanta da ba a asusun kowa ba amma tana da ɗaya daga cikin lambobinsa, sannan ya saka waɗanda aka zaɓa a asusunsa (tare da biyansu). Takarda tana riƙe lambarta da sunan da aka rubuta a lokacin. Ba ya taɓa bashi.
- Gwaji: STORE-100 (gwajin mutation 6); STORE-13 (hanyoyi 147), STORE-33.

## Bayanan mutum a ko'ina (22 Dec 2026) - branch store/data-audit

- **Adireshin kawowa layi ɗaya mai tsabta** (`textOf`): jiha, gari, adireshi, da sunan reshen GIG. A da `clip` kawai ake yi, don haka layi-sabo da haruffan da ke juya rubutu suna iya shiga takarda da na courier.
- **Lamba ta hanya ɗaya a oda:** checkout da sayarwar baƙo a kanta suna ajiye `buyerPhone` a tsarin 0XXXXXXXXXX. A da ana ajiye ta yadda aka rubuta ta ("2340803..."), sai neman sayarwar baƙo bai same ta ba.
- **Email yana sabunta kansa:** checkout (`fillWho`) da GET /me suna ajiye email ɗin asusun na yanzu a rikodi. A da mai saye da bai taɓa buɗe Bayanan shago ba ba shi da email a rikodi, kuma wanda ya canza email a Salog yana riƙe tsohon, don haka nema da email bai same su ba.
- **Neman haɗawa da ya tsufa:** buƙatar da rikodin shagonta an riga an haɗa shi da wani, ko an goge shi, ba a nuna ta.
- **Manta da abokin cinikin shago idan ya nema** (`POST /shop-customers/:uid/forget`, mai kamfani kaɗai, idan ba a binsa): wanda ba shi da app ba zai iya goge asusunsa ba. Ana cire suna, shago, lambobi da adireshi, ana sakin lambobin, rikodin yana nan (`erased`) don littattafai. Ba za a iya cika shi ko sayar masa ba bayan haka. An ƙara layi a shafin privacy.
- Gwaji: STORE-101 (gwajin mutation 7); STORE-13 (hanyoyi 148), STORE-33.
## Sauke bayanaina (22 Dec 2026) - branch store/my-data

- `GET /api/store/my-data`: duk abin da shago ke ajiye game da mutum a fayil ɗaya (JSON): rikodinsa (da canje-canjensa), sharuɗɗan bashi da ya amince da su, kowace oda, biya, rasit na biyan bashi, mayarwa, ƙorafi (da saƙonnin, ba tare da sunan ma'aikaci ba), abin da ya ajiye, "sanar da ni", da sanarwar da aka aika masa. Ba a saka abin da na kamfani ne kawai (bayanin ciki, wanda ya yi me), na wani mutum, ko token ɗin waya.
- App: Asusu > "Sauke bayanaina": yana ajiye fayil ɗin, sannan ya buɗe zaɓin "aika zuwa" (WhatsApp, imel, Files...).
- Admin: "Sauke bayanansa" a katin abokin ciniki (mai kamfani kaɗai, `GET /buyers/:uid/data`), ga wanda ba shi da app.
- Layi a shafin privacy.
- Gwaji: STORE-102 (gwajin mutation 3); STORE-13 (hanyoyi 149), STORE-33.

## Lambar waya ta kowace ƙasa (22 Dec 2026) - branch store/world-phones

- `functions/phones.js`: ƙa'ida ɗaya ga duk wuri. Lambar Najeriya ana ajiye ta kamar da (0 da lambobi goma). Ta wata ƙasa kuma ana ajiye ta da + da lambar ƙasar ("+447700900123", E.164, lambobi 8 zuwa 15). Dole a rubuta ta da + ko 00 tare da lambar ƙasar, domin ba tare da su ba ba za a iya bambanta ta da lambar Najeriya da aka rubuta da kuskure ba.
- Ana amfani da wannan ƙa'ida a: rajistar Salog (index.js, kwafi da gwajin PH-4 ke tabbatar da daidai yake), Bayanan shago, checkout, abokin cinikin shago, nema a admin, kullen lambobi, "mutum ɗaya, iyaka ɗaya", sayarwar baƙo, da WhatsApp a admin.
- App: `mobileNumber` (Salog AuthViewModel da Salog Store Api), da saƙonni masu misalin "+44 7700 900123".
- Abin da ba a canza ba: checkout na kasuwar Salog (GIGL a Najeriya) yana nan da lambar Najeriya.
- Gwaji: phones.test.js PH-1..4, STORE-103, SU-PH1, MobileNumberTest (app), StoreAnswersTest.

## Kawowa a wajen Najeriya (22 Dec 2026) - branch store/world-delivery

- Settings `abroad`: { enabled, countries: [{ code, feeKobo, days }], note, includedKg, perKgKobo }. Kowace ƙasa ana zaɓar ta daga jerin ƙasashen duniya (`functions/countries.js`, ISO 3166 daga iso3166.tab). Ba a karɓar Najeriya da lambobin ƙasa da ba su wanzu ba.
- Admin > Saituna > Kawowa > "Kawowa a wajen Najeriya": a nan ake kunnawa ko kashewa, ƙara ko cire ƙasashe, da saita kuɗi, tsawon lokaci, nauyi da kuɗin kowane kilo. Masu saye suna ganin ƙasashen da aka zaɓa kaɗai.
- Sabuwar hanyar kawowa `ABROAD`: checkout yana buƙatar ƙasa, gari, da adireshi (yanki ba dole ba). Kuɗin kawowa = kuɗin ƙasar + (kilo sama da includedKg × perKgKobo). Takardu da admin suna nuna ƙasar.
- App: zaɓin "A kawo a wajen Najeriya", zaɓin ƙasa (tare da kuɗinta), tsawon lokaci, yanki, gari da adireshi.
- Farashi yana nan a naira, kuma biya ta Paystack ne. Mai kamfani ne zai tabbatar a Paystack cewa ana karɓar katin ƙasashen waje.
- Gwaji: STORE-104, STORE-59 an sabunta shi.

## Yaruka: Faransanci, Larabci, Yarbanci, Igbo (22 Dec 2026) - branch store/languages

- App ɗin Salog Store yana da yaruka shida: Turanci, Hausa, Faransanci, Larabci, Yarbanci, Igbo. `T.lang` ne ke riƙe yaren; `T.hausa` yana nan don code ɗin da ke amfani da shi.
- Ana zaɓar yare a Asusu > Harshe: yaren waya, ko ɗaya daga cikin shidan, kowanne da sunansa a yarensa. Ana ajiye zaɓin a "lang" (zaɓin "hausa" na da ana karanta shi). Idan waya tana a ɗaya daga cikin waɗannan yaruka, app yana bin ta.
- Fassarori suna `storecore/src/main/resources/i18n/store-strings.json`, kuma Turanci ne mabuɗinsu. Akwai jumloli cikakku 481 da jumloli 47 masu abu a ciki ("Only {1} left") waɗanda ake gane su da tsari. Jumlar da babu fassararta tana fitowa a Turanci. Sunayen ma'auni (katan, buhu...) suna `UNIT_WORDS` a Core.kt.
- Larabci: dukkan shafuka suna juyawa daga dama zuwa hagu (`LocalLayoutDirection`).
- Gwaje-gwaje:
  - I18N-1: kowace jumla `T.t` a app tana da fassarori huɗu (ana karanta code ɗin Kotlin kai tsaye).
  - I18N-2: kowace fassara tana riƙe {n} ɗinta da sararin da ke gefe.
  - StringsTest (app).
- **Abin da ya rage:**
  - Saƙonnin server (kurakurai da sanarwar waya) ga Faransanci, Larabci, Yarbanci da Igbo suna fitowa a Turanci, saboda server yana da Turanci da Hausa kawai.
  - Admin yana nan da Turanci da Hausa.
  - Fassarar Yarbanci da Igbo musamman tana buƙatar mai jin yaren ya duba ta kafin a sake app.

## The server in the app's other four languages (22 December 2026)

Until now the Salog Store app could be read in six languages, but whatever the server itself said (a refusal, a
notice on the phone or in the app's list, the page after paying, why an account cannot be deleted yet) came in
English to anyone reading French, Arabic, Yoruba or Igbo.

- `functions/storeTalkMore.js` holds the words: every sentence that has Hausa in `storeTalk.js` (SAME, keyed by its
  English; SHAPED, keyed by its pattern, with `$1`, `$2` put back), all 46 notices, and the page after paying.
- `storeTalk.say(sentence, lang)`, `answerIn(body, lang)` and `notice(kind, lang, v)` pick the language; `langOf()`
  takes the six (`en ha fr ar yo ig`) and makes anything else English. `hausa()`/`hausaAnswer()` are as they were.
- `store.js`: refusals and answers follow the app's `X-Lang`; a phone is registered in any of the six; each notice is
  kept in all six (`store_notices`: `en ha fr ar yo ig`) and shown in the one asked for (one kept before has only
  English and Hausa, and is shown in English); the page after paying is in the language and right-to-left for Arabic.
- The app registers its phone in its language, and again whenever the language changes.
- Tests: `store-talk-langs.test.js` (TL-1..4: nothing left out, every `$n`, amount, name and order kept, no broken
  notice) and STORE-105 (through the routes).
- Still in English: the admin pages, the shop's web pages (`/shop`), and Salog's own notices of the shop.
  Yoruba and Igbo (and the others) were written without a native speaker: one should read them.
## The pictures full screen, over the app's own window (22 December 2026)

On a buyer's phone the pictures opened in a band: a grey strip above them where the clock is, and the small pictures
under the phone's own buttons. They were in a dialog, and a dialog's window falls short of the screen's edges in two
ways: Compose gives it the size of its content, at most the screen size Android reports (before Android 15 that
leaves the bars out), and some phones (Tecno, Infinix) lay it under their navigation buttons without saying how tall
those are. A first change (made the window the screen's size, not dimmed) would have been undone by Compose, which
sets the window's size again on every layout, and would have left the page behind showing.

- `ui/Overlay.kt`: OverlayHost, a layer over every screen in the app's own window (StoreActivity puts it at the
  root); Overlay { } shows something on it while it is in the composition, as a dialog would be.
- ImageViewer draws on that layer: the whole screen on every phone, the bars hidden while looking (a swipe shows
  them for a moment; they come back when it closes), the phone's back button closes it. Where there is no layer it
  falls back to a dialog made as whole as one can be (what is behind darkened to black).

## Signing up from any country, as the world's apps ask it (22 December 2026)

Until now a new account was asked only for "Phone number", with a Nigerian example; someone abroad had to know to
type their number with + and its code, and nobody was asked which country they live in.

- **Country** (Salog and Salog Store sign-up, Salog's "add your number", the shop's details and checkout): chosen from
  the list of the world's countries - flag, name in the app's language, calling code - with a search by name, two
  letters or code. First guessed from the phone (SIM, then network, then the phone's setting; Nigeria when none).
- **Phone number**: the chosen country's flag and code in front (a tap chooses another), the number written as that
  country writes it, with that country's own example. Checked by Google's libphonenumber (Phones.kt, a library now
  in storecore and so in both apps): a mobile number of that country, or it is refused with that said. A number
  pasted with + and a code moves the code to that country. Sent in the world's form; kept by the server as before.
- **Server**: `countries.js` DIAL (every country's calling code; Kosovo, Ascension and Tristan da Cunha added),
  `countryCode()`, `countryOfPhone()`. Sign-up and `POST /api/account/phone` take `country` (refused when not one;
  an app from before sends none and the number's country is kept). Kept in `users/{uid}/private/profile.country`.
  `GET /api/store/me` says `country`; checkout then starts with delivery abroad to it, when the company delivers there.
- Numbers of 7 digits in all are now taken (Niue, Tokelau): server, admin page and both apps.
- Tests: CO-1..2, SU-CO1, STORE-106; PhonesTest (Kotlin) checks the server's codes against libphonenumber, through
  `contract/dial-codes.json`, and that every country's own example mobile number is taken by the app and the server.
- Not changed: prices stay in naira (Paystack charges in naira; a card from abroad is charged by its bank in its money).

### Review of the country work (22 December 2026)

- The list of countries is drawn on the layer over the app's own window (ui/Overlay.kt), not in a dialog: a dialog's
  window, sized by Compose from the screen size Android reports, would have cut off the bottom of the list on
  Android 15 (the last countries out of reach) and left a grey strip under the clock. Salog's MainActivity has the
  layer too; its "Add your phone number" question (itself a dialog) is put away while the list is open.
- A number and its code are kept left to right in Arabic; the fields that open the list say so to a screen reader.
- Where one lives can be changed in the shop's details as well (PUT /api/store/me { country }, kept with the account's
  own details; "Please choose your country." when it is not one); Nigeria's states are asked only of those who live
  there; the account page shows the country of one who lives elsewhere, and numbers written for reading.
- "Download my data" says the country.
- Checkout: a number or a name being typed is no longer folded away, or replaced by the one on file, as it becomes whole.

## The audit of 22 December 2026

Every route of the shop was called with the wrong kind of value in every field (a fuzz of 150 routes, then of every
field of every request the tests make, in the state each test had reached - 10,940 requests), the admin page was
walked through in a browser at a phone's and a computer's width, and the app's code was read for what could break.

- **A field named "toString"** (JSON can carry one, an address too: ?q[toString]=x) made 34 routes answer 500, and one
  admin route never answer. What is sent is now made safe in the route gate before any work (defuse): such names are
  taken out at any depth; a query's values are text only.
- **Text that is not text** - an object, a list, true - was kept as "[object Object]" or "true" in 163 places (an
  order's name and address, a product's title, notes, references). It is now nothing (asText, for clip and textOf).
- **Amounts past exact**: 1e21 is a whole number to JavaScript; wholeKobo now takes only what is held exactly. A
  product's stock change has the same bound as a product saved whole (a million).
- **Days that are no day** ("2026-02-31", "2026-13-45") passed every check of a day's shape; realDay checks the day.
- **The payment window** (Paystack) moves onto the layer over the app's own window, as the pictures did: as a dialog,
  the foot of Paystack's page was out of reach on Android 15.
- The notification channel is named in the shop's language; the admin page reads "₦1,500", "N1500" and "1 500".
- Test STORE-107. Nothing else was found: no 500 for any other bad input, no page error or sideways overflow in the
  admin page at either width, in English or Hausa.

## The audit of the whole system (23 December 2026)

The shop was audited the day before; this time the rest of it: every one of Salog's own 183 routes run with the wrong
kind of value in every field (10,843 requests, the real server loaded whole on the in-memory Firestore - now kept in
the repo as `functions/test/support/wholeServer.js`), the same routes called by one person with the ids of another's
things (orders, disputes, tickets, chats, pages, groups, payouts - nothing changed hands and nothing private showed),
`admin.html` walked in a browser against the real routes (every tab, at a phone's and a computer's width, in English
and Hausa), and the Salog app's code read for what could break.

**The server**
- **What arrives is read safely, on every route** (`functions/safeInput.js`). 70 routes answered 500 for an object
  carrying its own toString/valueOf - sent in the JSON body, or in the address (Express 4 read ?q[toString]=x as such
  an object). The address is now read the plain way (`app.set('query parser', 'simple')`: words, lists of words, never
  objects - nothing sent here uses brackets), and the body is made safe right after it is read (`safeBody`: no key
  named toString, valueOf, __proto__ ... at any depth, nothing deeper than any client sends).
- **Text is text**: `clip` keeps only text and numbers; true, an object, a list are no text. A page's name and bio,
  a note to a seller, a support message, a username, a "not for me" listing were kept as "true" or "[object Object]".
- **A name in the address is one document's name**: Express turns %2F into "/", so /api/orders/a%2Fb%2Fc/cancel
  reached its route with the id "a/b/c" (twenty routes used such a name unchecked; every document such a path could
  reach is the server's own, so nothing came of it). Every :id, :uid, ... is now checked once for all routes
  (`app.param`), "." "..", and __x__ (names Firestore keeps for itself) included.
- An empty request to the Paystack address answers 400 (was 500); the money report wants times from 2020 to today
  (1e21 failed half-way); an /api address that is no route answers in JSON (404) instead of Express's own web page.
- **What the browser may run on this server's pages (CSP)**. The admin pages and the public pages (a shared product,
  post, video, page; the list of listings; the legal pages) share one address - and Firebase keeps the admin's
  sign-in in that browser, for that address. The admin pages' own scripts now carry a nonce made for each load, and the
  rule no longer lets any script written into the page run ('unsafe-inline' is gone; object-src, base-uri, form-action
  closed). The public pages had no rule at all: now only their pictures, videos, styles and - where they have one -
  their own nonce-stamped script. Checked in Chromium: the pages' own scripts run; a script or an onerror= put into the
  page is refused.
- **A second step for the admin page**: an account with an authenticator (set up from the shop's admin page, which
  offers it) could not sign in to `admin.html` at all - Firebase asks for the code, and the page said "check your
  password". It now asks for the code (English and Hausa). And the server can require it: with `ADMIN_REQUIRE_2FA=1`
  in the Render environment, no admin route answers a sign-in that did not pass a second step (in the environment, so
  that nobody signed in to the admin page can switch it off). Off until set.

**The Salog app**
- Pictures and videos full screen (a post's photos, a listing's gallery, a chat's picture and video, a group's video,
  a review's photo) are drawn over the app's own window with the phone's bars hidden - `WholeScreen` in storecore
  (`ui/ImageViewer.kt`), which the shop's pictures now use too. As dialogs they fell short of the screen's edges on some
  phones, as the shop's had.
- `Overlay` answers false when it is called from inside a window of its own (a dialog, a sheet): what the layer draws
  is in the app's window, under that one, and would not have been seen. The caller then opens a dialog above it.
- A listing with no photo is shown with one empty place for it; tapping that opened the gallery with no photo, which
  threw (`coerceIn(0, -1)`) and closed the app. It now closes the gallery.

**The admin page**: on a phone in Hausa, the money check's longest button ran past the screen's edge (a row's buttons
did not shrink); they now wrap.

Tests: SAFE-1..3 and INPUT-1..7 (`server-input.test.js`, every route run whole), RULES-1..3 (`page-rules.test.js`),
STEP-1..3 (`admin-second-step.test.js`), 2FA-1..3 (`admin-require-2fa.test.js`), REAL-5..6 (the real Express, in CI),
and `WholeScreenTest` (Robolectric, run by CI). Mutation checks for the server and the admin page: each change undone
one at a time is caught by these tests (the Kotlin test can only run in CI; it was not mutated).

Not changed, for the owner: the server runs on Render's free plan (it sleeps; the keep-awake ping only lessens that);
nothing in this repository sets up Firestore backups (point-in-time recovery and a daily backup are settings in Google
Cloud - worth checking that they are on); the admin pages would be safer at an address of their own
(admin.salogapp.com) than beside the public pages.

## The shop's front page, drawn anew (23 December 2026) - branch store/home-design

Asked for: the Home screen of Salog Store looked over everywhere and made as well ordered and as good to look at as the
largest shopping apps - better, for the people it is for. Those are traders restocking (by the carton and the bag, many
on the company's credit), mostly on mid-range Android phones and mobile data, Hausa first. So the page is built around
what they come to do: find goods fast, buy again what they buy every week, see the price that buying more brings, and
always know what they can spend and what the basket comes to.

How it was judged: `StoreScreensTest` (Robolectric, native graphics) draws the real front page - frame, places bar and
all - with a shop's worth of goods whose pictures are drawn in the test, in Hausa, English, Arabic (right to left), at
night, whole, with the shop closed and a payment late, and for someone new. CI writes the pictures into the log of a
run started by hand (`build-apk.yml`); they were looked at before the change and after each round.

What the pictures of the old page showed: the credit card was a tinted box with no sense of how much of the limit was
used; the shop's promises floated loose on the grey page; categories ran off the screen sideways (the fifth cut in
half); cards in a row were of different heights (one in the basket grew a row, one sold out shrank); the earlier price
took a line of its own and the price for buying more was not on the card at all; "Buy again" - the reason a trader
opens the app - was the fourth thing down; at night the top was a bright slab of purple with a black search box; and
nothing showed the basket's sum while it was being filled.

The new page, top to bottom:
- **The brand's band** (`HomeTop`): the shop's mark and name, where the goods go ("Deliver to Kano", tapped: the
  account), the bell with what is unread; the search box under it ("Search Salog Store"). The line with the name folds
  away as the goods are scrolled up and comes back as they come down (`FoldingTop`, a nested-scroll connection on the
  grid, inside the pull-to-refresh so that pulling down still refreshes once the line is back); the search box stays.
  Let go half way, it finishes to whichever end is nearer.
- **The band runs on into the page** (`FrontBand`): what the shop offers in its own facts (wholesale prices, delivery
  or collection, N-day returns), then white cards half on the band: the shop closed, with its own note (it takes no
  orders - said first, not at the checkout); and the trader's credit - what they can still take, large; a line that
  fills with how much of the limit is owed; "You owe ₦120,000 of your ₦500,000 limit"; Pay. Late or on hold, the figure
  is what is owed, in red, and Pay is red.
- **Buy again** first, then **categories four to a row** (seven and "See all" when there are more than eight), then
  **Prices cut** on a soft rose band of its own with "Up to 7% off" from the goods themselves, then **Picked for you /
  Popular**, then **All goods** with the order chips.
- **Every product card** (`ProductTile`) is a white card with its picture inset and rounded; the cut on the picture's
  top corner; "+" on its foot corner (36dp in a 48dp place for the thumb), which turns into "− n +" across the picture
  once the product is in the basket; under it what one buys ("a carton of 20 · from 2"), the name, the price with the
  earlier one struck through beside it, and one line kept for the one thing more worth knowing - "Only 4 left" in red,
  or the price at the next quantity that lowers it ("From 10: ₦13,200") in green. The line is kept when there is
  nothing on it, so every card of a row is the same height. Prices use figures of one width.
- **The basket floats at the foot** once something is in it (`BasketBar`): how many goods, what they come to, "View
  basket" - the grid stops above it, and so does the way back to the top.
- **The places bar** (`ShopTabs`): 64dp rather than Material's 80, the place you are in filled and purple, the others in
  outline and grey, as Salog's own bar.
- At night the band is a deep purple (`StoreTones`, a small set of the shop's colours Material has no name for), the
  search box a purple-grey; the floating basket keeps the brand's own purple, on which white reads at 7:1.

Kept on purpose: the system typeface (Roboto, as Salog; it has the hooked letters of Hausa, and Arabic falls back to the
phone's own), the brand's colours, and every word as the shop's own data - no promotion, banner or promise invented.

Found on the way and mended: the table of the other four languages tried its sentences with something in them longest
pattern first, and "{1} {2}" (any two things with a space between) came before "{1} left", "Add {1}", "Basket ({1})",
"To {1}", "More in {1}", " · from {1}" and others - all said in English in French, Arabic, Yoruba and Igbo. The most
particular now goes first (the most words of its own); `StringsTest` fills every sentence of the table with words
that have spaces in them and checks each comes back in its own translation, in all four languages.

Tests: `StoreScreensTest` (eight pictures, and the folding top tried by moving the goods), `StringsTest` (the new
words; every sentence with something in it), `store-strings.test.js` (I18N-1/2: every sentence translated).

## Every other screen of the shop, in the front page's language (23 December 2026) - branch store/screens-design

Asked for after the front page: every other part of the app looked over and made as well ordered and as good to look
at. Judged the same way - on pictures of the real screens, drawn in CI before and after - now for every screen: the
test gives the server's answers to `Api` itself (`Api.testAnswers`, never set by the app: every call answered from a
table, no network, nobody signed in) and draws each screen through the shop's own routing (`ShopScreens`, taken out of
`Shop` for it), with a sample trader - five orders in five states, a debt, notices, a complaint, the papers. 38
pictures: Hausa first, some in English, at night and in Arabic.

What the old pictures showed: categories were a list of first letters in circles; an order was one long white page
of lines and pill buttons, its goods named but never shown, its history a list of dates; the list of orders had no
pictures either; every card had a grey line drawn round it on a grey page; fields were all but square beside rounded
cards and buttons; empty and failed screens were a sentence alone; the account looked like any other list; notices and
complaints were text cards; the chat's own words were lavender on grey and the send button stood under two words;
signing in was a white page.

The language (Common.kt), so that each screen gets it by itself:
- Cards white on the grey page with nothing drawn round them (16dp corners); sections the same, with a numbered step
  where the page is a sequence (the checkout: who, delivery, payment).
- Corners as one family in the theme (`StoreShapes`): fields and menus 12dp, small parts 10dp, cards 16dp - every
  `OutlinedTextField` of the app follows. Buttons 12dp: `MainButton` (52dp, the one thing to press), `OtherButton`
  (48dp, outlined); one main button a card.
- Marks: `IconChip` (an icon in a soft square of the brand's colour, or of harm's) on menu lines, notices and receipts;
  `Notice` with its mark, the neutral one on the brand's soft colour (it was grey on grey); `Empty` and `Failed` with
  a mark in a circle and a real button.
- `BandHeader` and `bleed`: a place that wears the brand's band as the front page does (the account; its two pages).

The screens:
- **Categories**: three to a row, each with a picture of one of its own goods.
- **Orders**: each order with the pictures of its goods, the figure and how many goods, the goods in a line, and on
  credit what is left to pay; the filters as chips.
- **One order**: cards - where it stands (label, day, figure, the four steps, what happens next in the brand's soft
  colour, and what can be done now); on credit; the goods with their pictures and prices; delivery (the way, the
  tracking, who carries it, when); the return, when there is one; buying it again, help and the papers (as lines with
  their marks); what has happened, on a line of dots. Every condition and every action is as it was.
- **What I owe**: the figure and the two ways to pay in one card; the receipts as a line; what is owed with pictures.
- **Account**: on the band - the person, their shop, then a white card half on the band with their number, their
  market and the way to change them; lines with marks. The strip behind the clock wears the band there too.
- **Basket**: the price of one under the name, the line's figure bold, a bin at the corner, what buying more brings
  the price to beside the stepper.
- **Product**: how it reaches the buyer, from the shop's own settings as the checkout prices it - delivery to their
  state from the shop's fee, collecting at the shop, the days for returns.
- **Notices** with the mark of what each is about (an order, money, a complaint, goods back; harm's colour for what
  went wrong); **help** with the way to write first and lines with marks; the **chat** with the buyer's words in the
  brand's colour, the shop's on white, corners cut on their own side, and a round send button.
- **Signing in** and the e-mail step: the band with the mark and the name, the form in a white card half on it.

Not changed: what any screen does - every call, check, amount and condition is the same; the papers keep their paper
shape (they are documents, in English as before).

Tests: `StoreScreensTest` (38 pictures; all run in CI), the shop's other tests unchanged.

## The shop's admin page, in the app's language (23 December 2026)

What was wrong (pictures at a phone's and a computer's width, Hausa and English): the page had the brand's colour but
not the app's look. The name sat on grey with a box for a mark; signing in was a card alone on a grey page; the
chosen chip was black where the app's is purple; every card had a line drawn round it; buttons other than the main
one were grey words floating under a card (a shop customer's card in the sample had seven of them in a heap;
"Where it is" stood above the main button of an order); facts had small grey marks; the settings were twenty separate cards; an empty page was a
dashed box with a sentence; the staff's own words in a complaint were lavender on grey.

The language, the app's own (Common.kt, StoreTones), in functions/store-admin.html:
- **The band**: the app's purple (and its dark #221641), with what is written on it and what matters less there
  (`--band`, `--on-band`, `--on-band-quiet` - the same values as the app's tones, held equal by ADMIN-DESIGN-1). It
  carries the name across the top of a phone, down the side of a computer (the place open now a white pill), and over
  signing in, where the form is a white card rising into it, with the language at the band's corner. The mark is the
  app's S on its tile. The browser's bar takes the band's colour, light and dark.
- **Cards** white on the app's grey, with nothing drawn round them (16px corners); one that is late is ringed in red.
- **Buttons**: the main one purple and in full; every other the app's other button - outlined, in the brand's colour;
  what stops or undoes something in red words, last; confirming harm is a red button.
- **Under a card** (`tidy`): the main action in full, two more beside it on a trader's card (three on an order's), the
  rest under "More", as a list of the same buttons under the trader's or the order's name. Nothing is lost
  (ADMIN-DESIGN-2: every action reachable once, the list closes as one is chosen).
- **Chips**: the chosen one purple, as the app's. **Labels**: amber while an order waits for the shop, purple while it
  is under way (sent, ready at the shop), green once done.
- **Marks** in soft squares: on the facts of a card (phone, delivery), on the places under "More", and on each part
  of the settings - which are now one card a group, its parts the card's rows, each opening in place.
- **A sale at the counter** in three numbered steps, as the app numbers its checkout: the goods, the basket, payment.
- **Empty pages**: the mark in a soft circle, what is not here, what to do. **Search boxes** carry the magnifier.
  **Sheets** rise from the bottom of a phone with a handle (not on paper: the handle is for the screen only).
  **Loading** places are white cards with a light sheen. **The thread** of a complaint: the staff's own words in
  the brand's colour.

Not changed: what any place does - every call, check, permission, amount and word of the papers is as it was; the
papers (invoice, receipt, credit note, statement) keep their own shape and print as before. No script is written
into the page in any other way (its rules and nonce as before); the two pictures the design draws itself (the
magnifier, the empty page's mark) are data: addresses, which the page's rules allow.

Tests: ADMIN-DESIGN-1 and -2 (store-admin-design.test.js); the page's other tests unchanged; pictures of every place,
phone and computer, Hausa and English, light and dark, under the real page rules with no error but the sample seal's
address (not a photo store in the test server).

## The shop with big letters, on a small phone and right to left (audit, 24 December 2026)

How it was looked at: the server again with wrong input in every field of every route (the shop's 150 routes, 8,250
calls; Salog's 183, 10,843 calls) and one person calling every route with another's ids (2,302 calls) - nothing new
(one 503 that is by design: a test server cannot change sign-in settings); every check on main green; the server's
health page answering in under a second at every ping. Then the shop's screens drawn as people whose phones are set
otherwise see them (29 pictures from CI): letters one and a half times and twice as big, a 320dp phone, Arabic, at
night, French, Yoruba and Igbo.

What was wrong, and what is done about it:
- **Bulk prices** (a product's page, big letters): the price took the whole row and "10 or more" stood one letter under
  another. Now the quantity (with what it saves under it) and the price each have a share of the row.
- **A line of the account with a value** ("Call the shop 0803...", "WhatsApp +234..."): the value squeezed the name to
  "Wh / ats / App". Now side by side where both fit, the value under the name where not.
- **The orders' chips**: "Finished" a syllable a line. Now a row that moves sideways, each chip on one line.
- **An order's steps**: on one line each, a long one ran into the next. Now up to two lines, centred under its dot.
- **Buttons**: one line, cut with "..." ("Report a problem with this ord..."). Now at least 52/48dp, taller on two lines
  when the words need it. **Call the shop / WhatsApp**: side by side where each name fits its half, else one under
  the other (measured, not guessed).
- **The front page's top line and the floating basket** (twice-size letters): a fixed height cut "Deliver to Kano" and
  the sum in half. Now at least their height, taller when needed; the top folds away by however tall it is drawn. Then,
  in the pictures of the mended screens, the basket's sum read "₦62,9": the words "View basket" beside it took their room
  first. Now the sum is laid out first and always whole, the words have what is left (up to two lines), and where even
  their longest word does not fit only the arrow shows - the whole bar is the way to the basket, and says so when read out.
- **Right to left**: "+234..." read "234...+" (the shop's numbers on the account: now kept left to right, as the
  buyer's own number already was); "22 Dec, 06:23" read "Dec, 06:23 22" inside an Arabic line (days now kept left to
  right as one piece); an English message, the shop's address, its notes and a product's description were laid out
  right to left, the full stop at the start and "12 Zoo Road" as "Zoo Road 12" (words someone wrote now keep the
  direction of their own language: `ownWords()`).
- **French**: "un(e) sac", "un(e) carton sur 20" -> "par sac", "par carton de 20".
- **The update screen** after signing in kept the sign-in band's white marks on its white strip: now dark there.

Tests (StoreScreensTest, Robolectric - CI): bigLettersBulkPrices, bigLettersAccountLines, bigLettersOrderChips,
bigLettersOrderPage, bigLettersHome, hugeLettersHome, arabicNumbersReadLeftToRight, arabicKeepsAnEnglishMessageLeftToRight -
each reads how the words were laid out, not a picture: their lines, and whether cut off - by their height, their number of
lines and a "..." (not by their width: the test's account of a text is laid out again at the whole width it was allowed,
so every short word read as wider than its room - the first version of these tests failed on the mended screens for that).
Right to left they read what each text is given - the marks that keep a number or a date left to right, a message told to
follow its own first letter - not where the letters fell: the test machine's measuring puts letters left to right whatever
the direction (a first version that read where they fell passed on the old screens too; their pictures have the full stop
at the start). The pictures of the same screens show where the letters fall. Each test was also run on the old screens, on
a branch for looking only: all failed there but bigLettersHome - at one and a half times the old front page was whole too
(it was cut at twice the size, hugeLettersHome); it stays as a guard.

Seen and left as they are (small, or a change of their own): dates use English month names in every language; at twice
the size the numbers on the bell and the basket cover their marks, the names of the places at the foot are cut ("Ruku..."),
and on a 360dp phone at one and a half times the orders page's title is cut beside its two words; "Deliver to Kano" is a
small place to tap.

**The admin page** (`/admin/store`), measured in Chromium at 260, 320, 360 and 390 px wide (as on main after the new
design): on a 360px phone Customer care was 16px wider than the screen (a complaint's last message, kept to one line, held
its card wide; 56px at 320, 116px at 260) and the phone drew the whole page smaller; on narrower screens the band at the top
wrapped the name a letter a line - 103px tall at 320px, and on a page made bigger (260px) 250px, half the screen, and it
stays at the top; at 260px the last place's count reached 12px past the screen's edge and the books' select 11px. Now: a
card in a list may be narrower than its longest line (`.grid>*{min-width:0}`), the band's name and the line under it keep to
one line each (cut with "..."), the language button keeps only its mark on the narrowest screens (read out, it still says
it changes the language), the bar at the foot clips what reaches past it, a select is never wider than the screen. Every
place now fits at all four widths (ADMIN-DESIGN-3).

Not changed: what any screen does or sends. The only words changed are the two French ones above; the basket bar's way
is now also said when read out, in the words already on it.

## The admin page's orders, short (24 December 2026)

The shop's owner, on a phone: the order cards were too big - they should be made so the work is easy. On a 360px phone one
order's card took the whole screen (513 to 726px for each of the eight sample orders, the list 5,262px), finished orders as
much as new ones: its steps, its goods, the phone, the address, the tracking, its number and up to five buttons.

Now a card is two lines - who and how much; where the order stands (and, when money is owed, how much - red once overdue),
when, and from which market - and under them only the one thing to do now: start preparing, sent out or ready to collect,
delivered or collected, record a payment that is owed, money handed back, ask Paystack again. A finished order has none, and
is 82px. Tapped, the card opens on the rest, as it was: who bought it, the steps, the next step in words, the goods, the
phone, where it goes, the tracking, payments by hand, the credit, the note, its number, and its other actions (where it is,
the invoice or credit note, paid outside the app, goods brought back, cancelling) - three, then "More". An opened order stays
open when the list is drawn again after something is done to it; an order found by its number or phone opens by itself. The
same eight orders: 1,427px. On a computer, the same cards side by side.

"Paid outside the app" moved inside the card: an order not paid yet waits for the buyer to pay in the app, and recording a
payment made to the company instead is the exception (it still asks for the amount, how it came and a note).

Tests: ADMIN-ORDERS-1 to 5 (store-admin-orders.test.js), on the card's own code with stand-ins for the browser - a finished
order's two lines with everything inside and no action lost; for each state the one thing to do now on the card, nothing
twice; owed money on the card; opening, staying open after a redraw, closing, one order found already open; closed details
hidden whatever they are laid out as. Eight mutations of the card, each caught. ADMIN-DESIGN-2 follows the order's "More" to
its new place.

Not changed: what any order's action does or sends, and who may do it - the same permission checks decide each button.
