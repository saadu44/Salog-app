# Minimal Docker image for the Salog backend (functions/).
#
# Why this file exists: the Render service "Salog.appN" (https://salog-appn.onrender.com,
# the URL the Android app is built to call) is configured on Render's side to build with
# Docker rather than Render's native Node environment, and that setting cannot be changed
# after a service is created. Without a real Dockerfile, Render's Docker build step was
# mistakenly trying to parse index.js itself as a Dockerfile and failing on line 1. Adding
# this file gives it what it expects, with no change needed to Render's dashboard settings,
# no new service, no new URL, and no environment variables to re-enter.
#
# This does exactly what Render's native Node buildpack was already doing: npm install,
# then `node index.js`, listening on the PORT Render provides.
FROM node:18-alpine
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
