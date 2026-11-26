'use strict';
// GIG Logistics (GIGL) third-party courier API client: login, live pricing, shipment
// creation, tracking and cancellation. See the signed SLA/Ecommerce Agreement and NDA
// (GIG Logistics Technologies Ltd <-> SALOG DIGITAL INNOVATIONS LIMITED, RC 9938562) and
// GIGL's "Third Party API" reference docs for the full contract; this file implements only
// the calls Salog actually needs, called from index.js.
//
// SECURITY: the GIGL login email and password are SERVER ONLY. They live in Render's
// environment variables (GIGL_BASE_URL, GIGL_LOGIN_EMAIL, GIGL_LOGIN_PASSWORD) - never in
// Firestore, git, the Docker image, or the Android app - exactly like PAYSTACK_SECRET_KEY
// elsewhere in this server. Nothing in here, and nothing the admin panel calls, can read
// those values back out; the admin panel can only ask this file to try logging in and report
// whether it worked (see the /api/admin/gigl-check route in index.js).
//
// RESPONSE SHAPE: GIGL wraps every response twice - the raw HTTP body is
// {success, data: {message, apiId, status, data}} - where the INNERMOST "data" is the thing
// each endpoint actually promises (the access token, a price, a waybill, the station list...).
// giglRequest() below unwraps this once so every function here just returns that innermost
// "data" plus a plain {ok, httpStatus, message} - callers never see the double wrapper.
//
// Confirmed against GIGL's own docs and a live example response (2026-11-10): logging in
// returns the token under the field name "access-token" - the same name used for the request
// header on every other call - and the JWT itself carries standard "iat"/"exp" claims, which
// jwtExpMs() below reads to know when to quietly log in again.

// ---- Enums from GIGL's API docs (used when building request payloads elsewhere) ----
const GIGL_VEHICLE_TYPE = { CAR: 0, BIKE: 1, VAN: 2, TRUCK: 3 };
const GIGL_SHIPMENT_TYPE = { SPECIAL: 0, REGULAR: 1, ECOMMERCE: 2, STORE: 3, HAULAGE: 4 };
const GIGL_PICKUP_OPTIONS = { HOME_DELIVERY: 0, SERVICE_CENTRE: 1 };
const GIGL_COMPANY_TYPE = { CORPORATE: 0, ECOMMERCE: 1, CLIENT: 2 }; // Salog's own account is Ecommerce (1)

// How long ONE request to GIGL may take (the login, or any call). There used to be no limit, so a
// request GIGL never answered held its caller for as long as Node allows by default (about five
// minutes) - longer than the two minutes the /ship route in index.js then waited before letting a
// second /ship request book the same order again. One call can be up to four requests (log in,
// call, and once more of each after a surprise 401), so the longest it can take is four times this:
// index.js keeps SHIPPING_STALE_MS above that. Running out of time comes back like any other
// network failure (networkError) - "we do not know what GIGL did", never a refusal.
const GIGL_TIMEOUT_MS = 50 * 1000;

// Reads and validates the three Render env vars. Returns null (never throws) when any of them
// is missing, so the rest of the server keeps working even before these are set on Render -
// GIGL is an optional, seller-chosen delivery method, not something the whole app depends on.
function giglConfig(env = process.env) {
  const baseUrl = (env.GIGL_BASE_URL || '').trim().replace(/\/+$/, '');
  const email = (env.GIGL_LOGIN_EMAIL || '').trim();
  const password = env.GIGL_LOGIN_PASSWORD || ''; // not trimmed: a real password could start/end with a space
  if (!/^https:\/\//.test(baseUrl) || !email || !password) return null;
  return { baseUrl, email, password };
}

// Reads the "exp" claim (seconds since epoch) out of a JWT's payload without verifying its
// signature - we trust it because GIGL just handed it to us over HTTPS; we only need to know
// when to quietly log in again. Returns null on anything unexpected rather than throwing.
function jwtExpMs(token) {
  try {
    const parts = String(token).split('.');
    if (parts.length < 2) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const payload = JSON.parse(Buffer.from(b64 + pad, 'base64').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch (_) {
    return null;
  }
}

// In-memory token cache (this server is one long-running Node process on Render, so this is
// shared by every request - same pattern as paystackCache in index.js). Never logged, never
// exposed through any route.
let giglTokenCache = { token: null, expMs: 0 };

// The reason the last giglLogin() attempt failed (null when the last attempt succeeded, or
// none has run yet). Diagnostics only, for /api/admin/gigl-check to show something more useful
// than "it didn't work" - never includes the email/password themselves.
let lastLoginError = null;
function giglLastLoginError() {
  return lastLoginError;
}

// GIGL's docs show the token coming back at outer.data.data['access-token'] (the double
// envelope documented at the top of this file), confirmed against a real example response -
// but a live call on 2026-11-10 got a 200/"Success" with no token at that exact spot, so this
// also tries one level less of wrapping and a few likely alternate key spellings before giving
// up, in case the real server doesn't match its own docs exactly.
function extractAccessToken(outer) {
  const spots = [outer && outer.data && outer.data.data, outer && outer.data, outer];
  const keys = ['access-token', 'accessToken', 'access_token', 'AccessToken', 'Token', 'token'];
  for (const obj of spots) {
    if (!obj || typeof obj !== 'object') continue;
    for (const k of keys) {
      // A real JWT is long; this also avoids matching an unrelated short string by accident.
      if (typeof obj[k] === 'string' && obj[k].length > 20) return obj[k];
    }
  }
  return null;
}

function safeKeys(obj) {
  return obj && typeof obj === 'object' ? Object.keys(obj).join(', ') || '(empty object)' : typeof obj;
}

// Short, safe-to-log description of any value's shape, for diagnostics (never includes GIGL
// credentials - this is only ever called on response bodies, and station data isn't sensitive).
function describeShape(x) {
  if (Array.isArray(x)) return `array(len=${x.length})`;
  if (x && typeof x === 'object') return `object{${safeKeys(x)}}`;
  return String(x === undefined ? 'undefined' : x === null ? 'null' : typeof x);
}

async function giglLogin() {
  const cfg = giglConfig();
  if (!cfg) {
    lastLoginError = { httpStatus: 0, message: 'GIGL_BASE_URL / GIGL_LOGIN_EMAIL / GIGL_LOGIN_PASSWORD not fully set on Render' };
    console.error('GIGL login skipped:', lastLoginError.message);
    return null;
  }
  try {
    const res = await fetch(cfg.baseUrl + '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email: cfg.email, password: cfg.password }),
      signal: AbortSignal.timeout(GIGL_TIMEOUT_MS),
    });
    const outer = await res.json().catch(() => ({}));
    const inner = (outer && outer.data) || {};
    const token = extractAccessToken(outer);
    if (!res.ok || !token) {
      const detail = res.ok
        ? `HTTP 200 but no access-token found. top-level keys: [${safeKeys(outer)}]; .data keys: [${safeKeys(outer && outer.data)}]; .data.data keys: [${safeKeys(outer && outer.data && outer.data.data)}]`
        : (inner.message || outer.message || '(no message)');
      lastLoginError = { httpStatus: res.status, message: detail };
      console.error('GIGL login failed', res.status, lastLoginError.message);
      return null;
    }
    lastLoginError = null;
    // If we somehow can't read "exp" from the token, assume it's good for 1h so we don't cache it forever.
    const expMs = jwtExpMs(token) || Date.now() + 60 * 60 * 1000;
    giglTokenCache = { token, expMs };
    return token;
  } catch (e) {
    lastLoginError = { httpStatus: 0, message: 'network error: ' + e.message };
    console.error('GIGL login network error', e.message);
    return null;
  }
}

// Returns a usable access token, logging in again only when the cached one is missing or
// close to expiry (or when forceRefresh is set, e.g. after a surprise 401).
async function getGiglToken(forceRefresh = false) {
  const SAFETY_MARGIN_MS = 10 * 60 * 1000; // log in again 10 minutes before the token actually expires
  if (!forceRefresh && giglTokenCache.token && Date.now() < giglTokenCache.expMs - SAFETY_MARGIN_MS) {
    return giglTokenCache.token;
  }
  return giglLogin();
}

// Generic authenticated GIGL call. Unwraps the double response envelope and returns
// {ok, httpStatus, data, message, apiId}. Never throws - network/parse problems come back as
// {ok:false, networkError:true} instead, same spirit as paystack() in index.js.
async function giglRequest(method, path, body, _retried) {
  const cfg = giglConfig();
  if (!cfg) return { ok: false, httpStatus: 0, data: null, message: 'GIGL is not configured on this server yet', networkError: false };
  const token = await getGiglToken();
  if (!token) return { ok: false, httpStatus: 0, data: null, message: 'Could not log in to GIGL - check GIGL_LOGIN_EMAIL/GIGL_LOGIN_PASSWORD on Render', networkError: false };
  try {
    const res = await fetch(cfg.baseUrl + path, {
      method,
      headers: { 'access-token': token, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(GIGL_TIMEOUT_MS),
    });
    if (res.status === 401 && !_retried) {
      // The cached token may have just been invalidated on GIGL's side - log in fresh, once, and retry.
      const fresh = await getGiglToken(true);
      if (fresh) return giglRequest(method, path, body, true);
    }
    const outer = await res.json().catch(() => ({}));
    const inner = (outer && outer.data) || {};
    const ok = res.ok && outer.success !== false;
    if (!ok) console.error('gigl', method, path, res.status, inner.message || outer.message || '(no message)');
    // raw: the whole parsed response, before the inner.data unwrap above - only giglGetStations()
    // uses this so far (its own list isn't always at inner.data - see extractStationList below),
    // kept on every call since the same per-endpoint wrapping surprise could turn up elsewhere.
    return { ok, httpStatus: res.status, data: inner.data, message: inner.message || outer.message || '', apiId: inner.apiId, raw: outer };
  } catch (e) {
    console.error('gigl network error', method, path, e.message);
    return { ok: false, httpStatus: 0, data: null, message: 'network error', networkError: true };
  }
}

// Live price quote. payload needs SenderStationId/ReceiverStationId (or lat/long), VehicleType,
// PickUpOptions and ShipmentItems[] (each with Weight, Value, ...). Quotes are NOT binding -
// /capture/preshipment below recalculates independently, so the same VehicleType/PickUpOptions
// must be replayed there to get a matching price.
async function giglPriceQuote(payload) {
  return giglRequest('POST', '/price/v3', payload);
}

// Extracts a delivery price (in Naira) from a /price/v3 response, trying several plausible
// paths/field names - same reasoning as extractAccessToken/extractStationList above: this
// endpoint's real response shape has not been confirmed against a live call yet (unlike login
// and the station list, which both turned out not to match their own docs), so this tries
// several candidates and fails loudly, with the full shape, rather than silently guessing 0 or
// picking the wrong number - a wrong delivery price is real money for a real buyer.
function extractQuotedPrice(outer) {
  const spots = [
    outer,
    outer && outer.data,
    outer && outer.data && outer.data.data,
    outer && outer.data && outer.data.data && Array.isArray(outer.data.data) && outer.data.data[0],
  ];
  const keys = ['TotalAmount', 'Price', 'DeliveryPrice', 'Total', 'GrandTotal', 'Amount', 'price', 'amount', 'total'];
  for (const obj of spots) {
    if (!obj || typeof obj !== 'object') continue;
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'number' && v > 0) return v;
      if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)) && Number(v) > 0) return Number(v);
    }
  }
  return null;
}

// Live, NON-BINDING delivery price quote between two GIGL branches. Salog always has the buyer
// and seller each pick their own nearest branch (never a home pickup/delivery address), so
// PickUpOptions is always SERVICE_CENTRE at both ends - that is the whole point of the station
// pickers. The real, binding price is only set when the shipment is actually created
// (giglCreateShipment) - this is only a preview shown to the buyer before they pay. vehicleType/
// pickUpOptions are returned alongside the price so the caller can store them and REPLAY the
// exact same values at shipment-creation time later - GIGL's own docs warn the quote and the
// real capture must use the same VehicleType/PickUpOptions or the prices will not match.
//
// Live calls against /price/v3 on 2026-11-10, iterating on GIGL's own error messages (none of
// this is documented anywhere available to us):
//   1. station-only payload -> "ReceiverLocation is required"
//   2. ReceiverLocation as a plain string (the state name) -> "ReceiverLocation must be of type
//      object" - so it is a nested object, not a label.
//   3. ReceiverLocation as an empty object {} -> "ReceiverLocation.Latitude" is required - so it
//      is a real {Latitude, Longitude} geo-point, not just any object.
//   4. *Location sent as {Latitude:0, Longitude:0} -> no complaint about Location at all; the
//      error moved on to "ShipmentItems[0].ShipmentType" is required. Two things confirmed by
//      this round: (a) the station list's own fields were checked (see the admin check's
//      "Fields:" line) and GIGL genuinely never hands us per-station coordinates - StationId/
//      StationName/StationCode/StateId/StateName/etc, nothing geo - so there was never a real
//      coordinate to send anyway; (b) GIGL's validator accepted the 0/0 placeholder and moved
//      past it rather than rejecting it, which is a good early sign (not yet final proof - that
//      needs a real returned price to look sane) that *Location is required-by-schema but not
//      actually used to price a station-to-station SERVICE_CENTRE route.
//   5. ShipmentType sent as GIGL_SHIPMENT_TYPE.ECOMMERCE (2) -> "ShipmentItems[0].ShipmentType"
//      must be one of [1, 0] - so, for THIS field at least, only 0/1 are real; the 5-value enum
//      (ECOMMERCE/STORE/HAULAGE = 2/3/4) either belongs to a different call (e.g. shipment
//      creation, not pricing) or is simply wrong, same as other GIGL "docs" this session. The
//      signed SLA (ecommerce.txt para 1.9) defines "Regular shipments" as "All shipments not in
//      the [Dangerous Goods / Sensitive Items] categories" - ordinary marketplace parcels (not
//      hazardous chemicals, not legal tender/certificates) are squarely Regular, not Special, so
//      this sends GIGL_SHIPMENT_TYPE.REGULAR (1), not ECOMMERCE - grounded in the SLA's own
//      definition, not a blind guess between the two allowed values.
//   6. ShipmentType(1) accepted with no complaint; error moved on to "ShipmentItems[0].ItemName"
//      is required - a separate field from Description, so both are sent now (ItemName as a
//      short label, Description unchanged as the longer text) rather than guessing one replaces
//      the other.
//   7. ItemName accepted; error moved on to "ShipmentItems[0].IsVolumetric" is required - this is
//      the standard courier concept of volumetric (dimensional: Length x Width x Height) weight
//      vs actual weight, where the courier bills whichever is larger for a bulky-but-light
//      parcel. Salog's Product only ever collects weightKg from sellers, never dimensions, so
//      this sends IsVolumetric: false (bill by actual Weight, which we do have) rather than
//      true, which would need Length/Width/Height Salog has no way to collect today. If GIGL's
//      next error asks for dimension fields anyway, that confirms false alone isn't enough and
//      Product will need new dimension fields before GIGL pricing can go further.
//   8. IsVolumetric(false) accepted; error moved on to a differently-worded message - not another
//      bare "X is required", but "ReceiverAddress is required when Receiver latitude and
//      longitude are both 0." This is GIGL explaining its actual rule: *Location's 0/0 placeholder
//      is fine ONLY as long as a text *Address is also given as a fallback (confirms the earlier
//      guess in round 4 that 0/0 is accepted, just not on its own). Both Sender and Receiver send
//      the identical 0/0 placeholder, so by the same rule Sender almost certainly needs
//      SenderAddress too - added here for both sides at once (not waiting for a second, separate
//      "SenderAddress is required" round-trip) since GIGL's own wording already states the general
//      rule, not just one field. Built as "{StationName}, {StateName}, Nigeria" - the only address
//      Salog actually has for a GIGL branch (no street-level address exists anywhere in the
//      station list - see the admin check's "Fields:" line).
// Returns the ShipmentItems fields that describe a package's physical size: real dimensions
// (and IsVolumetric:true) when the caller actually has all three, in cm - otherwise exactly
// today's weight-only shape (IsVolumetric:false, no Length/Height/Width keys added at all), so
// every existing caller that never passes these - which is still every caller except the new
// optional "pick a standard box size" product feature - is completely unaffected. Shared by the
// price quote and the real shipment capture below so both always agree on this: the real capture
// must replay exactly what was quoted, same discipline as every other quoted field (see
// quoteGiglDelivery's own comment in index.js on why vehicleType/pickUpOptions are snapshotted
// for the same reason).
function volumetricFields(lengthCm, heightCm, widthCm) {
  const nums = [lengthCm, heightCm, widthCm];
  if (nums.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)) {
    return { IsVolumetric: true, Length: lengthCm, Height: heightCm, Width: widthCm };
  }
  return { IsVolumetric: false };
}

async function giglQuoteDeliveryPrice({ senderStationId, receiverStationId, senderLocation, receiverLocation, senderAddress, receiverAddress, weightKg, valueNgn, description, packageLengthCm, packageHeightCm, packageWidthCm }) {
  const vehicleType = GIGL_VEHICLE_TYPE.BIKE; // small marketplace parcels; see weightKg on Product
  // Station IDs come from GIGL's own station list as real JSON numbers (see normalizeStation), but
  // every OTHER caller (Firestore, the Android app, req.body) only ever has them as strings - GIGL
  // station pickers store/send StationId as a String throughout the app. Coerced to Number() here,
  // once, for every caller, rather than trusting each call site to remember - a string in a numeric
  // GIGL field is exactly the kind of untested-shape mistake this whole file has been chasing.
  //
  // Either side may instead have NO station at all (senderStationId/receiverStationId left null,
  // undefined, or '') - a seller or buyer in "home address" mode rather than "branch" mode. Confirmed
  // live against GIGL's own /price/v3 (Nov 10 admin-check pickup/delivery-mode exploration, tests 2
  // and 3): a bare address with no StationId is accepted and priced normally, mixed freely with a
  // real StationId on the other side. A station id that IS given must still be a real number - same
  // fail-fast guard as before, just no longer forced on a side that has none to give.
  let senderId = null;
  if (senderStationId !== null && senderStationId !== undefined && senderStationId !== '') {
    senderId = Number(senderStationId);
    if (!Number.isFinite(senderId)) {
      return { ok: false, priceNgn: null, vehicleType, pickUpOptions: null, message: 'Invalid GIG Logistics station id.' };
    }
  }
  let receiverId = null;
  if (receiverStationId !== null && receiverStationId !== undefined && receiverStationId !== '') {
    receiverId = Number(receiverStationId);
    if (!Number.isFinite(receiverId)) {
      return { ok: false, priceNgn: null, vehicleType, pickUpOptions: null, message: 'Invalid GIG Logistics station id.' };
    }
  }
  // PickUpOptions is a real, price-affecting field, not a formality - confirmed live that the exact
  // same station+address pairing quoted about ₦1,146 MORE as HOME_DELIVERY than as SERVICE_CENTRE
  // (same exploration as above, tests 2 vs 3). Set it honestly from what's actually happening rather
  // than defaulting to whichever value GIGL's validator happens to tolerate: HOME_DELIVERY whenever
  // either side is a bare address with no station, SERVICE_CENTRE only when both sides are real GIGL
  // branches - exactly today's behavior when both are branches.
  const pickUpOptions = (senderId === null || receiverId === null)
    ? GIGL_PICKUP_OPTIONS.HOME_DELIVERY
    : GIGL_PICKUP_OPTIONS.SERVICE_CENTRE;
  // Confirmed live (see comment above): GIGL's station list has no coordinate fields at all, and
  // GIGL's own validator raised no objection to this placeholder, so there is no real value to
  // send here yet - this is schema-filler, not a real geo-point. *Address (below) is what makes
  // the 0/0 placeholder acceptable to GIGL, for a station leg or a home leg alike.
  const DUMMY_LOCATION = { Latitude: 0, Longitude: 0 };
  const payload = {
    SenderLocation: senderLocation && typeof senderLocation === 'object' ? senderLocation : DUMMY_LOCATION,
    ReceiverLocation: receiverLocation && typeof receiverLocation === 'object' ? receiverLocation : DUMMY_LOCATION,
    SenderAddress: String(senderAddress || ''),
    ReceiverAddress: String(receiverAddress || ''),
    VehicleType: vehicleType,
    PickUpOptions: pickUpOptions,
    ShipmentItems: [{
      Weight: weightKg,
      Value: valueNgn,
      ItemName: String(description || 'Marketplace item').slice(0, 100),
      Description: String(description || 'Marketplace item').slice(0, 200),
      Quantity: 1,
      ShipmentType: GIGL_SHIPMENT_TYPE.REGULAR,
      // IsVolumetric:false (plain weight) unless a real chosen box size was passed in - see
      // volumetricFields() above.
      ...volumetricFields(packageLengthCm, packageHeightCm, packageWidthCm),
    }],
  };
  // StationId fields are only sent at all for a side that actually has one - omitted entirely (not
  // sent as 0 or null) for a home-address side, matching exactly what the live exploration above
  // proved GIGL's quote endpoint accepts.
  if (senderId !== null) payload.SenderStationId = senderId;
  if (receiverId !== null) payload.ReceiverStationId = receiverId;
  const r = await giglPriceQuote(payload);
  if (!r.ok) return { ok: false, priceNgn: null, vehicleType, pickUpOptions, message: r.message || ('HTTP ' + r.httpStatus) };
  const price = extractQuotedPrice(r.raw);
  if (price == null) {
    return {
      ok: false, priceNgn: null, vehicleType, pickUpOptions,
      message: `connected, but could not find a price in the response - top-level: ${describeShape(r.raw)}; ` +
        `.data: ${describeShape(r.raw && r.raw.data)}; .data.data: ${describeShape(r.raw && r.raw.data && r.raw.data.data)}`,
    };
  }
  return { ok: true, priceNgn: price, vehicleType, pickUpOptions, message: '' };
}

// Creates a real shipment (single sender/receiver - what Salog needs; raw passthrough to
// /capture/preshipment - see giglCaptureShipment() below for the actual payload Salog sends).
// Returns only a Waybill; call giglGetShipmentPrice() below for the authoritative charged amount.
async function giglCreateShipment(payload) {
  return giglRequest('POST', '/capture/preshipment', payload);
}

// Builds the real /capture/preshipment payload and creates a REAL, BILLABLE shipment - unlike
// giglQuoteDeliveryPrice above (free, non-binding, safe to call any number of times), every
// successful call here books an actual GIGL pickup/delivery. Task D (the order /ship endpoint)
// is the only intended caller, and only once per order (see its own idempotency guard) - by
// design this must never run at payment or at acceptance, only once an order can no longer be
// plainly cancelled (see cancelOrder's own status guard in index.js).
//
// Payload shape confirmed directly from GIGL's own hosted API reference (gig-logistics.readme.io,
// "Capture PreShipment Mobile", screenshotted by the Salog team 2026-11-10 - a private/partner-
// only doc site this server has no way to reach on its own) rather than by live trial and error
// the way giglQuoteDeliveryPrice's shape was discovered above - unlike a price quote, a wrong
// guess here would create a real shipment, so this was deliberately NOT reverse-engineered by
// trial and error against production. Confirmed fields (required unless noted):
//   SenderDetails: { SenderName, SenderPhoneNumber, SenderAddress (<=500 chars),
//     InputtedSenderAddress, SenderLocality, SenderLocation: {Latitude, Longitude},
//     SenderStationId (optional - omitted entirely for a home-address sender, exactly like
//     giglQuoteDeliveryPrice's SenderStationId) }
//   ReceiverDetails: { ReceiverName, ReceiverPhoneNumber, ReceiverAddress (<=500 chars),
//     InputtedReceiverAddress, ReceiverLocation: {Latitude, Longitude},
//     ReceiverStationId (optional, omitted for a home-address receiver) } - no Locality field
//     exists on this side at all (confirmed - asymmetric with SenderDetails).
//   ShipmentDetails: { VehicleType (enum 0=CAR/1=BIKE/2=VAN/3=TRUCK, required - matches
//     GIGL_VEHICLE_TYPE exactly), IsCashOnDelivery (boolean - Salog is a prepaid escrow
//     marketplace, so always false) }
//   ShipmentItems: [{ Description, Quantity (>=1), ShipmentType (enum, allowed [0,1,4] here -
//     NOTE wider than /price/v3's own [0,1] - still sends REGULAR=1, same reasoning as the
//     quote), ItemName, Value, Weight, IsVolumetric (false - plain weight - unless a real chosen
//     box size is given, same volumetricFields() helper and same optional packageLengthCm/
//     packageHeightCm/packageWidthCm params as the quote above - whatever was quoted must be
//     replayed here exactly, so a listing's "pick a standard box size" choice prices and ships
//     consistently) }] - one entry for the whole order/shipment, same "everything ships
//     together" principle already used for a cart quote.
// Notably ABSENT from this endpoint (unlike /price/v3): no PickUpOptions field at all - whether a
// side is a branch or a home address is expressed purely by including/omitting that side's
// StationId. Also absent: CompanyType/CustomerType (seen only in Get PreShipment Mobile Details'
// READ response, not in this endpoint's request schema - presumably set server-side from the
// access token/account, not a caller input, so this never sends them).
//
// InputtedSenderAddress/InputtedReceiverAddress are sent identical to SenderAddress/
// ReceiverAddress (GIGL's own mobile app likely uses these for "what the user typed" vs. a
// geocoded result; Salog has no separate geocoding step, so there is only ever one address to
// give either field). SenderLocation/ReceiverLocation reuse the exact {Latitude:0, Longitude:0}
// placeholder already confirmed safe for /price/v3 (see giglQuoteDeliveryPrice's own comment) -
// GIGL's station list still has no coordinates, and this is a sibling endpoint on the same API,
// so the same placeholder is used here rather than assumed untested.
//
// SenderLocality has no receiver equivalent in GIGL's schema. For a branch sender there is no
// city-level address either (see giglQuoteDeliveryPrice's own comment on the station list's
// fields), so this falls back to the station's own state name - the closest thing Salog has to
// an area name for a branch.
async function giglCaptureShipment({
  senderStationId, senderName, senderPhone, senderAddress, senderLocality,
  receiverStationId, receiverName, receiverPhone, receiverAddress,
  weightKg, valueNgn, description, vehicleType,
  packageLengthCm, packageHeightCm, packageWidthCm,
}) {
  let senderId = null;
  if (senderStationId !== null && senderStationId !== undefined && senderStationId !== '') {
    senderId = Number(senderStationId);
    if (!Number.isFinite(senderId)) return { ok: false, waybill: null, message: 'Invalid GIG Logistics sender station id.' };
  }
  let receiverId = null;
  if (receiverStationId !== null && receiverStationId !== undefined && receiverStationId !== '') {
    receiverId = Number(receiverStationId);
    if (!Number.isFinite(receiverId)) return { ok: false, waybill: null, message: 'Invalid GIG Logistics receiver station id.' };
  }
  const DUMMY_LOCATION = { Latitude: 0, Longitude: 0 };
  const SenderDetails = {
    SenderName: String(senderName || '').slice(0, 100),
    SenderPhoneNumber: String(senderPhone || '').slice(0, 20),
    SenderAddress: String(senderAddress || '').slice(0, 500),
    InputtedSenderAddress: String(senderAddress || '').slice(0, 500),
    SenderLocality: String(senderLocality || '').slice(0, 100),
    SenderLocation: DUMMY_LOCATION,
  };
  if (senderId !== null) SenderDetails.SenderStationId = senderId;
  const ReceiverDetails = {
    ReceiverName: String(receiverName || '').slice(0, 100),
    ReceiverPhoneNumber: String(receiverPhone || '').slice(0, 20),
    ReceiverAddress: String(receiverAddress || '').slice(0, 500),
    InputtedReceiverAddress: String(receiverAddress || '').slice(0, 500),
    ReceiverLocation: DUMMY_LOCATION,
  };
  if (receiverId !== null) ReceiverDetails.ReceiverStationId = receiverId;
  const payload = {
    SenderDetails, ReceiverDetails,
    ShipmentDetails: { VehicleType: vehicleType, IsCashOnDelivery: false },
    // One item for the whole shipment (Weight/Value are already the ORDER's totals by the time
    // this is called - see quoteGiglDelivery's own totalWeightKg/totalValueNgn in index.js).
    ShipmentItems: [{
      Description: String(description || 'Marketplace item').slice(0, 200),
      ItemName: String(description || 'Marketplace item').slice(0, 100),
      Quantity: 1,
      ShipmentType: GIGL_SHIPMENT_TYPE.REGULAR,
      Weight: weightKg,
      Value: valueNgn,
      // Same volumetricFields() helper as giglQuoteDeliveryPrice above - IsVolumetric:false
      // (plain weight) unless a real chosen box size was passed in.
      ...volumetricFields(packageLengthCm, packageHeightCm, packageWidthCm),
    }],
  };
  const r = await giglCreateShipment(payload);
  if (!r.ok) return { ok: false, waybill: null, message: r.message || ('HTTP ' + r.httpStatus) };
  // Confirmed by a real production response on 2026-11-10: r.data (giglRequest's own generic
  // double-unwrap, outer.data.data - right for some endpoints, e.g. the price quote) came back
  // undefined for THIS endpoint. Rather than assume one fixed shape here too, this now tries
  // r.raw.data (one level shallower - outer.data directly) and r.raw itself (no envelope at all)
  // as well, same defensive spirit as extractTrackingList/extractQuotedPrice above for their own
  // endpoints, each of which also turned out not to match GIGL's own docs on the first try.
  let waybill = null;
  for (const c of [r.data, r.raw && r.raw.data, r.raw]) {
    if (c && typeof c === 'object' && c.Waybill) { waybill = c.Waybill; break; }
  }
  if (!waybill) {
    // Kept deliberately short - this has to survive BOTH the Android client's friendlyError()
    // 140-char swap AND a plain system Toast's own, much tighter real visible-text limit
    // (confirmed empirically in production, 2026-11-10 - see the matching comment on the /ship
    // route's own create.ok branch in index.js), so every character here earns its place. Only
    // shows the first two candidates (a: r.data, b: r.raw.data) - if the fallback above still
    // did not find a Waybill in either of those or in r.raw itself, this is enough to keep
    // narrowing down GIGL's real shape without needing a third slot.
    return {
      ok: false, waybill: null,
      message: `no Waybill (a:${describeShape(r.data)} b:${describeShape(r.raw && r.raw.data)})`,
    };
  }
  return { ok: true, waybill, message: '' };
}

// The authoritative, final price for an already-created shipment (data comes back as an array
// even for one waybill).
async function giglGetShipmentPrice(waybill) {
  return giglRequest('GET', '/get/preshipment?Waybill=' + encodeURIComponent(waybill));
}

// Same endpoint as giglGetShipmentPrice() above (GET /get/preshipment?Waybill=...), which only
// returns the raw price fields - this extracts the delivery-STATUS fields instead (IsDelivered,
// IsCancelled, shipmentstatus, WaybillImageUrl), confirmed against the user's screenshots of
// GIGL's own docs example (2026-11-13). Used as a fallback by the admin proof-of-delivery check
// in index.js: giglGetProofOfDelivery's /shipment/proofOfDelivery endpoint needs a REAL courier
// to have scanned a signature at the doorstep - confirmed live on 2026-11-13, where a real,
// successfully-shipped STAGING order's proofOfDelivery call came back a bare HTTP 404 (no JSON
// body at all, not even GIGL's usual {status,message,apiId,data} shape, and not documented as a
// possible response for that endpoint either) - almost certainly because staging/test shipments
// never go through a real doorstep scan. This endpoint still tells admin GIGL's own
// delivered/cancelled status even when there is no signature photo to show.
async function giglGetPreshipmentDetails(waybill) {
  const wb = String(waybill || '').trim();
  if (!wb) return { ok: false, found: false, message: 'A waybill is required.' };
  const r = await giglRequest('GET', '/get/preshipment?Waybill=' + encodeURIComponent(wb));
  if (!r.ok) return { ok: false, found: false, message: r.message || ('HTTP ' + r.httpStatus) };
  let list = null;
  for (const c of [r.data, r.raw && r.raw.data, r.raw]) {
    if (Array.isArray(c)) { list = c; break; }
  }
  if (!list) {
    return {
      ok: false, found: false,
      message: `connected, but no array found in the response (a:${describeShape(r.data)} b:${describeShape(r.raw && r.raw.data)})`,
    };
  }
  const match = list.find((x) => x && String(x.Waybill) === wb) || list[0] || null;
  if (!match) return { ok: true, found: false, message: '' };
  return {
    ok: true,
    found: true,
    delivered: !!match.IsDelivered,
    cancelled: !!match.IsCancelled,
    statusText: match.shipmentstatus ? String(match.shipmentstatus) : '',
    waybillImageUrl: match.WaybillImageUrl || null,
    message: '',
  };
}

// Finds the actual tracking array in the raw response, trying several plausible spots. GIGL's own
// docs example for THIS endpoint (confirmed via the user's screenshots, 2026-11-10) shows no outer
// {success, data:{...}} envelope at all - just {message, apiId, status, data: [...]} directly -
// unlike every other endpoint in this file, which all use that double wrap (see this file's own
// header comment). giglGetStations() above already found a DIFFERENT GIGL endpoint whose live
// response didn't match its own docs either, so this tries the docs-confirmed unwrapped spot
// first, then the usual double wrap, before giving up - never trust one shape assumption alone
// for an endpoint that has not been live-tested yet.
function extractTrackingList(outer) {
  const candidates = [
    outer && outer.data,
    outer && outer.data && outer.data.data,
    outer,
  ];
  for (const c of candidates) {
    if (Array.isArray(c)) return c;
  }
  return null;
}

// GIGL's own "Scan Status List" (confirmed via the user's screenshots, 2026-11-10) has ~90
// Code/Reason/Comment entries shared between real shipment-lifecycle scans and purely internal
// notification triggers that should never reach here (USER_LOGIN, WEBPICKUP, ecommerce-signup
// confirmation emails, and the like) - only the real lifecycle codes are mapped below; anything
// else falls through to giglStatusLabel()'s own fallback (the raw ScanStatusComment GIGL already
// gives, never hidden or dropped). International-only codes (customs, UK/US/Ghana office scans)
// are deliberately left unmapped too - Salog ships domestically, so they would only ever appear
// for a batch/haulage the business itself books outside of a normal buyer order, and showing the
// raw comment for that rare case is perfectly fine.
const GIGL_STATUS_LABELS = {
  // Pickup / creation
  MCRT: 'Shipment created', CRT: 'Shipment created', MAPT: 'Pickup assigned',
  MENP: 'Courier en route for pickup', DLP: 'Pickup delayed', PICKED: 'Picked up', MPIK: 'Picked up',
  // Transit
  DTR: 'In transit', DST: 'In transit', DSC: 'In transit', AST: 'In transit', ARP: 'In transit',
  APT: 'In transit', TRO: 'In transit', ARO: 'In transit', GOP: 'In transit', MDSE: 'In transit', MSVC: 'In transit',
  // Out for delivery
  ADF: 'Arrived at delivery facility', AHD: 'Arrived for home delivery', WC: 'With courier for delivery',
  OFDU: 'Out for delivery', MSHC: 'Out for delivery', AD: 'Out for delivery',
  ATD: 'Delivery attempt failed - will retry',
  // Delivered
  MAHD: 'Delivered', SHD: 'Delivered', OKC: 'Delivered', OKT: 'Delivered',
  // Failed / returned
  DFA: 'Delivery unsuccessful', FID: 'Delivery failed', MRTE: 'Returned to hub', SRHUB: 'Returned to hub',
  SRC: 'Returned to service centre', MRTD: 'Rerouted', DASH: 'Shipment damaged', SDR: 'Shipment destroyed',
  DLD: 'Delivery delayed',
  // Cancelled
  MSCC: 'Cancelled by customer', MSCP: 'Cancelled by courier', SSC: 'Cancelled',
  // Misc
  CLS: 'Under claims review', MRR: 'Misrouted - being corrected', OVDSHP: 'Shipment overdue',
  DUBC: 'Awaiting customer pickup', STKP: 'Held at facility longer than usual',
};

function giglStatusLabel(code, fallbackComment) {
  if (code && GIGL_STATUS_LABELS[code]) return GIGL_STATUS_LABELS[code];
  const comment = fallbackComment && String(fallbackComment).trim();
  if (comment) return comment;
  return code ? `GIGL status: ${code}` : 'Status unavailable';
}

// Current status + full scan history for one shipment. Returns scans oldest-first (same order
// GIGL gives them), each with a clean label (never a raw code alone - see giglStatusLabel above)
// and dateTimeMs (epoch ms, parsed from GIGL's own DateTimeUtc - matches how every other
// timestamp in this app is stored, rather than passing GIGL's "...WAT" local-time string for the
// client to somehow parse itself).
async function giglTrackShipment(waybill) {
  const r = await giglRequest('GET', '/track/mobileShipment?Waybill=' + encodeURIComponent(waybill));
  if (!r.ok) return { ok: false, shipment: null, message: r.message || ('HTTP ' + r.httpStatus) };
  const list = extractTrackingList(r.raw);
  if (!Array.isArray(list) || list.length === 0) {
    return {
      ok: false, shipment: null,
      message: `connected, but no tracking entry found for this waybill - top-level: ${describeShape(r.raw)}; .data: ${describeShape(r.raw && r.raw.data)}`,
    };
  }
  // Exactly one waybill is ever queried here, so the first entry is the right one regardless of
  // how many the array happens to hold.
  const entry = list[0] || {};
  const rawScans = Array.isArray(entry.MobileShipmentTrackings) ? entry.MobileShipmentTrackings : [];
  const scans = rawScans.map((s) => {
    const code = s && s.Status ? String(s.Status) : '';
    const ms = s && s.DateTimeUtc ? Date.parse(s.DateTimeUtc) : NaN;
    return {
      code,
      label: giglStatusLabel(code, s && (s.ScanStatusComment || s.ScanStatusReason || s.ScanStatusIncident)),
      dateTimeMs: Number.isFinite(ms) ? ms : null,
    };
  });
  return {
    ok: true,
    shipment: { waybill: entry.Waybill || waybill, amountNgn: typeof entry.Amount === 'number' ? entry.Amount : null, scans },
    message: '',
  };
}

// Cancels a shipment (auto-generates a ReturnWaybill if it was already picked up). GIGL never
// charges a cancellation fee; blocked once a shipment is processed/delivered/already cancelled.
// Safe to retry.
//
// GIGL's own docs for this endpoint (confirmed via the user's screenshots, 2026-11-13) show the
// useful fields ONE LEVEL ABOVE where giglRequest's generic double-unwrap looks: their example
// response is {message, apiId, status, data:{Waybill, ReturnWaybill?}} - a single wrap, not the
// outer.data.data double-wrap giglRequest assumes by default. That puts the real data at
// r.raw.data, not r.data - the exact same "docs don't match giglRequest's default" surprise as
// giglCaptureShipment/giglTrackShipment above, so this does not trust the documented shape blindly
// either: it checks r.raw.data first (what the docs show), then still falls back to r.data and
// r.raw in case a live call ever disagrees with GIGL's own docs here too, same defensive spirit.
async function giglCancelShipment(waybill, cancelReason) {
  if (!waybill) return { ok: false, returnWaybill: null, message: 'Waybill is required.' };
  const body = { Waybill: String(waybill) };
  if (cancelReason) body.CancelReason = String(cancelReason).slice(0, 200);
  const r = await giglRequest('POST', '/cancel/preshipment', body);
  if (!r.ok) return { ok: false, returnWaybill: null, message: r.message || ('HTTP ' + r.httpStatus) };
  let returnWaybill = null;
  for (const c of [r.raw && r.raw.data, r.data, r.raw]) {
    if (c && typeof c === 'object' && c.ReturnWaybill) { returnWaybill = c.ReturnWaybill; break; }
  }
  return { ok: true, returnWaybill, message: r.message || (returnWaybill ? 'Shipment cancelled; a return shipment was created.' : 'Shipment cancelled.') };
}

// Proof of delivery (signature photo + POD document URL) for up to 20 waybills in one call -
// accepts a single waybill string too, for the common case of checking just one order/dispute.
// GIGL's own docs example for this endpoint (confirmed via the user's screenshots, 2026-11-13)
// already matches giglRequest's generic double-unwrap (outer.data.data.{foundWaybills,
// notFoundWaybills} -> r.data.{foundWaybills,notFoundWaybills}) - unlike Cancel/Capture Preshipment
// above, which both needed a shallower level. Still not trusted blindly: every other endpoint in
// this file needed at least one fallback the first time it was actually called live, so this tries
// r.data first (what the docs show) and still falls back to r.raw.data/r.raw before giving up.
async function giglGetProofOfDelivery(waybills) {
  const list = (Array.isArray(waybills) ? waybills : [waybills]).filter(Boolean).map(String).slice(0, 20);
  if (!list.length) return { ok: false, found: [], notFound: [], message: 'At least one waybill is required.' };
  const r = await giglRequest('POST', '/shipment/proofOfDelivery', { Waybill: list });
  if (!r.ok) return { ok: false, found: [], notFound: [], message: r.message || ('HTTP ' + r.httpStatus) };
  let found = null, notFound = [];
  for (const c of [r.data, r.raw && r.raw.data, r.raw]) {
    if (c && typeof c === 'object' && (Array.isArray(c.foundWaybills) || Array.isArray(c.notFoundWaybills))) {
      found = Array.isArray(c.foundWaybills) ? c.foundWaybills : [];
      notFound = Array.isArray(c.notFoundWaybills) ? c.notFoundWaybills.map(String) : [];
      break;
    }
  }
  if (found === null) {
    return {
      ok: false, found: [], notFound: [],
      message: `connected, but no foundWaybills/notFoundWaybills in the response (a:${describeShape(r.data)} b:${describeShape(r.raw && r.raw.data)})`,
    };
  }
  return {
    ok: true,
    found: found.map((f) => ({
      waybill: f && f.waybill != null ? String(f.waybill) : '',
      delivered: !!(f && f.deliveredStatus),
      signatureImageUrl: (f && f.signatureImageUrl) || null,
      proofOfDeliveryUrl: (f && f.proofOfDeliveryUrl) || null,
    })),
    notFound,
    message: '',
  };
}

// Catalog of standard package/box types (Description, CountryId, Length, Height, Width, Weight -
// dimensions in cm, Weight in kg - confirmed by a real call on 2026-11-13: entries like
// {Description:"BLACK BOX 152x152x100mm", Length:15.2, Height:15.2, Width:10, Weight:1} - 15.2cm
// matches 152mm, confirming the unit). GIGL's own docs call this a "catalog of ... types" (plural)
// but show a single object as the example response body; the real response is in fact an array of
// several entries, sitting at the SAME single-wrap level as Cancel Preshipment above (r.raw.data -
// NOT r.data, which comes up undefined here since giglRequest's generic double-unwrap assumes one
// level deeper than this endpoint actually has - there is no outer.data.data for this endpoint).
async function giglGetPackageTypes(countryId) {
  const path = '/shipmentPackage/get' + (countryId ? ('?CountryId=' + encodeURIComponent(countryId)) : '');
  const r = await giglRequest('GET', path);
  if (!r.ok) return { ok: false, types: [], message: r.message || ('HTTP ' + r.httpStatus) };
  let list = null;
  for (const c of [r.raw && r.raw.data, r.data, r.raw]) {
    if (Array.isArray(c)) { list = c; break; }
  }
  if (list === null) {
    return {
      ok: false,
      types: [],
      message: `connected, but no array found in the response (a:${describeShape(r.raw && r.raw.data)} b:${describeShape(r.data)})`,
    };
  }
  return {
    ok: true,
    types: list
      .map((t) => ({
        description: t && t.Description ? String(t.Description) : '',
        lengthCm: t && typeof t.Length === 'number' ? t.Length : null,
        heightCm: t && typeof t.Height === 'number' ? t.Height : null,
        widthCm: t && typeof t.Width === 'number' ? t.Width : null,
        weightKg: t && typeof t.Weight === 'number' ? t.Weight : null,
      }))
      .filter((t) => t.description && t.lengthCm && t.heightCm && t.widthCm),
    message: '',
  };
}

// Finds the actual array of stations in the raw response, trying several plausible spots - same
// reasoning as extractAccessToken() above: a live gigl-check on 2026-11-10 showed this endpoint's
// real response does NOT hold the array at the double-wrap spot (outer.data.data) that GIGL's docs
// and every other confirmed endpoint use, so this also tries no envelope at all, a single wrap, and
// a "stations" key at a few depths, before giving up. Returns null (never throws) if none match.
function extractStationList(outer) {
  const candidates = [
    outer,
    outer && outer.data,
    outer && outer.data && outer.data.data,
    outer && outer.data && outer.data.data && outer.data.data.stations,
    outer && outer.data && outer.data.stations,
    outer && outer.stations,
  ];
  for (const c of candidates) {
    if (Array.isArray(c)) return c;
  }
  return null;
}

// Full Nigeria station list (no query params allowed). Barely changes, so it's cached in memory
// for a day; pass forceRefresh to bypass that (the admin GIGL check does this).
let giglStationsCache = { at: 0, data: null };
async function giglGetStations(forceRefresh) {
  const CACHE_MS = 24 * 60 * 60 * 1000;
  if (!forceRefresh && giglStationsCache.data && Date.now() - giglStationsCache.at < CACHE_MS) {
    return { ok: true, httpStatus: 200, data: giglStationsCache.data, message: '' };
  }
  const r = await giglRequest('GET', '/localstations/get');
  if (!r.ok) return r;
  const list = extractStationList(r.raw);
  if (!Array.isArray(list)) {
    return {
      ok: false, httpStatus: r.httpStatus, data: null,
      message: `connected, but could not find a station array in the response - top-level: ${describeShape(r.raw)}; ` +
        `.data: ${describeShape(r.raw && r.raw.data)}; .data.data: ${describeShape(r.raw && r.raw.data && r.raw.data.data)}`,
    };
  }
  giglStationsCache = { at: Date.now(), data: list };
  return { ok: true, httpStatus: 200, data: list, message: '' };
}

// Maps a raw GIGL station to a stable {id, name, stateId, stateName} shape for the app, trying
// a few plausible field-name variants - the live login response didn't match its own docs
// exactly (see giglLogin() above), so this doesn't assume the station list's documented field
// names are exactly right either. id/name come back null (never throw) if nothing matches.
function normalizeStation(raw) {
  raw = raw || {};
  const pick = (...keys) => {
    for (const k of keys) if (raw[k] != null && raw[k] !== '') return raw[k];
    return null;
  };
  return {
    id: pick('StationId', 'stationId', 'Id', 'id'),
    name: pick('StationName', 'stationName', 'Name', 'name'),
    stateId: pick('StateId', 'stateId'),
    stateName: pick('StateName', 'stateName', 'State', 'state'),
  };
}

module.exports = {
  giglConfig,
  getGiglToken,
  giglLastLoginError,
  normalizeStation,
  giglRequest,
  giglPriceQuote,
  giglQuoteDeliveryPrice,
  giglCreateShipment,
  giglCaptureShipment,
  giglGetShipmentPrice,
  giglGetPreshipmentDetails,
  giglTrackShipment,
  giglCancelShipment,
  giglGetProofOfDelivery,
  giglGetPackageTypes,
  giglGetStations,
  GIGL_VEHICLE_TYPE,
  GIGL_SHIPMENT_TYPE,
  GIGL_PICKUP_OPTIONS,
  GIGL_COMPANY_TYPE,
  GIGL_TIMEOUT_MS,
};
