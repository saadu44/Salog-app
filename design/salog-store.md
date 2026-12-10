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

## Admin

`/admin/store` (`functions/store-admin.html`), signed in to with an admin account like `/admin`.
Three parts: orders, products, settings. Pictures are made smaller in the browser, then sent to
`POST /api/admin/store/image`, which judges them by their bytes and stores them in R2 under `store/`.

## Not in this version

- A GIG Logistics shipment is priced automatically but booked by the company; the waybill number is
  typed in when the order is marked as sent.
- No push notification when an order changes state.
- A product has no variants (size, colour).
