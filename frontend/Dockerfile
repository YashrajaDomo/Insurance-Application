# syntax=docker/dockerfile:1.7
# SPA image: build with Node, serve the static files with unprivileged nginx (port 3000).
# Build from the repo root:  docker build -f frontend/Dockerfile .
# Base image digests are pinned by Renovate (see .github/renovate.json).
ARG NODE_IMAGE=node:22-alpine
# 1.28 is end-of-life and its image ships an nginx with fixable CRITICAL CVEs; mainline gets fixes first.
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.31-alpine

FROM ${NODE_IMAGE} AS build
WORKDIR /app
# Workspace manifests first so `npm ci` is cached until dependencies change.
COPY package.json package-lock.json ./
COPY libs/service-kit/package.json libs/service-kit/
COPY gateway/package.json gateway/
COPY frontend/package.json frontend/
COPY services/identity-access/package.json services/identity-access/
COPY services/customer-product/package.json services/customer-product/
COPY services/quote-policy/package.json services/quote-policy/
COPY services/claims/package.json services/claims/
COPY services/payments-billing/package.json services/payments-billing/
COPY services/notification-document/package.json services/notification-document/
COPY services/ai-agents/package.json services/ai-agents/
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.base.json ./
COPY contracts contracts
COPY frontend frontend
RUN npm run build --workspace frontend

FROM ${NGINX_IMAGE} AS runtime
# Patch the base image's OS packages (needs root; the image switches back to uid 101 below).
USER root
RUN apk upgrade --no-cache
COPY --chown=root:root frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build --chown=root:root /app/frontend/dist /usr/share/nginx/html
# nginx-unprivileged runs as uid 101; files stay root-owned and read-only.
USER 101
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
