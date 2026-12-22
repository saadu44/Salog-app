'use strict';
// Public legal pages (Google Play needs a privacy-policy URL and a "how to delete my account" URL).
const SUPPORT = (process.env.SUPPORT_EMAIL || 'support@salogapp.com').trim();
const UPDATED = '18 October 2026';

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} - Salog</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#14171a;--mut:#657786;--brand:#6d28d9;--line:#e6e8eb}
@media(prefers-color-scheme:dark){:root{--bg:#0f1114;--fg:#eef0f2;--mut:#9aa5b1;--line:#2a2f36;--brand:#a78bfa}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:720px;margin:0 auto;padding:28px 18px 60px}
h1{font-size:28px;margin:0 0 4px}h2{font-size:19px;margin:30px 0 6px;color:var(--brand)}
p,li{color:var(--fg)}.mut{color:var(--mut);font-size:14px}ul{padding-left:20px}
a{color:var(--brand)}.box{border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin:16px 0}
</style></head><body><main>${body}</main></body></html>`;

const privacy = page('Privacy Policy', `
<h1>Salog Privacy Policy</h1><p class="mut">Last updated: ${UPDATED}</p>
<p>Salog is a social and marketplace app. This page explains what information we collect, why, and the choices you have.</p>

<h2>Information we collect</h2>
<ul>
<li><b>Account details:</b> your email address or phone number, name, username, profile photo and bio, and the country you live in (you choose it when you make your account; it is kept privately with your phone number and used to start your deliveries there).</li>
<li><b>Content you create:</b> posts, photos, videos, voice messages, chat messages, product listings, reviews and group activity.</li>
<li><b>Orders and payments:</b> order details, delivery information you provide, and payment status. Card and bank details are entered on our payment partner's secure payment page; we never see or store your full card number.</li>
<li><b>Payout details (sellers):</b> bank name, account number and account name, used only to send you your earnings.</li>
<li><b>Device and usage data:</b> notification token, app version, crash reports, and usage statistics through Google Firebase Analytics (for example which screens and products are viewed, what is added to the basket and when an order is placed), used to deliver notifications, keep the apps stable and improve them. Salog Store does not collect your device's advertising ID.</li>
</ul>

<h2>How we use it</h2>
<ul>
<li>To run your account, show your content and let you chat, buy and sell.</li>
<li>To process payments, refunds and payouts under Salog Buyer Protection.</li>
<li>To send notifications about messages, orders and activity.</li>
<li>To prevent fraud, enforce our rules and resolve disputes.</li>
</ul>

<h2>Who we share it with</h2>
<p>We do not sell your personal information. We share only what is needed with the trusted service providers that run Salog, such as providers of sign-in and database services, notifications, crash reporting and app analytics, photo, video and voice storage, server hosting, and payment processing and payouts. They may only use your information to provide their service to us. Other users see the content you choose to make public, and a buyer and seller see each other's order details.</p>

<h2>Permissions</h2>
<ul>
<li><b>Camera and photos:</b> to take or choose pictures and videos for posts and listings.</li>
<li><b>Microphone:</b> to record voice messages and video.</li>
<li><b>Notifications:</b> to tell you about messages and orders.</li>
</ul>

<h2>How long we keep it</h2>
<p>We keep your information while your account is active. When you delete your account we remove your profile and the content listed on our <a href="/delete-account">account deletion page</a>. Order and payment records are kept for as long as the law and our fraud-prevention duties require.</p>

<h2>Your choices</h2>
<ul>
<li>Edit your profile and content inside the app at any time.</li>
<li>Get a copy of everything Salog Store keeps about you: in the Salog Store app, Account &gt; Download my data. If you buy at the shop without the app, ask the shop for it.</li>
<li>Delete your account inside the app (Profile) or via <a href="/delete-account">this page</a>.</li>
<li>If you buy at the Salog Store shop without the app, ask the shop to delete your customer record. Once nothing is owed, your name, shop name, phone numbers and address are removed; records of past sales and payments are kept, as described above.</li>
<li>Turn off notifications in your phone settings.</li>
</ul>

<h2>Children</h2>
<p>Salog is not for children under 18. If you believe a child has an account, contact us and we will remove it.</p>

<h2>Security</h2>
<p>Data travels over encrypted connections and access to our database is restricted by security rules. No system is perfectly secure, so please use a strong password.</p>

<h2>Changes</h2>
<p>If we change this policy we will update the date above.</p>

<h2>Contact</h2>
<p>Questions or requests: <a href="mailto:${SUPPORT}">${SUPPORT}</a></p>
`);

const del = page('Delete your account', `
<h1>Delete your Salog account</h1><p class="mut">Last updated: ${UPDATED}</p>
<div class="box"><b>Fastest way:</b> open Salog, go to <b>Profile</b>, tap the settings (gear) and choose <b>Delete account</b>. Confirm and your account is removed immediately.</div>

<h2>What is deleted</h2>
<ul>
<li>Your profile (name, username, photo, bio) and sign-in account.</li>
<li>Your posts and your product listings.</li>
<li>Your notification registrations.</li>
</ul>

<h2>What is kept</h2>
<ul>
<li>Order and payment records, as required for accounting, fraud prevention and dispute handling.</li>
<li>Messages you sent may remain visible to the people you chatted with.</li>
</ul>

<h2>Before you delete</h2>
<ul>
<li>Finish or cancel any open orders.</li>
<li>Withdraw any money left in your Salog wallet. An account with a balance or an open order cannot be deleted yet, so nobody loses money.</li>
</ul>

<h2>Cannot open the app?</h2>
<p>Email <a href="mailto:${SUPPORT}">${SUPPORT}</a> from the address registered on your account with the subject "Delete my account". We will remove it within 14 days.</p>
`);

module.exports = { privacy, del };
