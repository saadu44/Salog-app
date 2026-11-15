# Minimal Docker image for the Salog backend (functions/).
#
# Why this file exists: the Render service "Salog.appN" (https://salog-appn.onrender.com,
# reachable by the Android app through the custom domain https://api.salogapp.com) is
# configured on Render's side to build with
# Docker rather than Render's native Node environment, and that setting cannot be changed
# after a service is created. Without a real Dockerfile, Render's Docker build step was
# mistakenly trying to parse index.js itself as a Dockerfile and failing on line 1. Adding
# this file gives it what it expects, with no change needed to Render's dashboard settings,
# no new service, no new URL, and no environment variables to re-enter.
#
# This does exactly what Render's native Node buildpack was already doing: npm install,
# then `node index.js`, listening on the PORT Render provides.
#
# Node 22, not 18: firebase-admin 14.5.0's own package.json declares
# "engines": { "node": ">=22" }. On Node 18 the install still "succeeds" but
# silently drops optionalDependencies whose own engines check fails against
# the running Node - in this case @google-cloud/firestore, which Salog
# requires directly (functions/index.js uses getFirestore()) - so the
# container built fine but crashed on boot with "Cannot find module
# '@google-cloud/firestore'". package.json also now lists it as a direct
# dependency as a second safeguard, but matching the Node version firebase-
# admin itself declares is the real fix.
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
# `npm install` (not `npm ci`) on purpose: package.json's "overrides" pins
# "jose" to a CommonJS-compatible 4.x release (newer jose is ESM-only and
# crashes firebase-admin's require('jose') chain via jwks-rsa with
# ERR_REQUIRE_ESM), and the committed lockfile predates that pin. `npm
# install` reconciles the two and rewrites the lock as needed; `npm ci`
# would refuse to run against a now out-of-sync lockfile.
RUN npm install --omit=dev
COPY . .
EXPOSE 3000
CMD ["node", "index.js"]
