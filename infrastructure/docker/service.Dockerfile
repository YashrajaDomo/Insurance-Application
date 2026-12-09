# syntax=docker/dockerfile:1.7
# Shared multi-stage image for every Node workspace (6 services + gateway).
# Build from the repo root:  docker build -f infrastructure/docker/service.Dockerfile --build-arg WORKSPACE=services/claims .
# Base image digests are pinned by Renovate in CI (see .github/renovate.json).
ARG NODE_IMAGE=node:22-alpine

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
ARG WORKSPACE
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

FROM deps AS build
ARG WORKSPACE
COPY tsconfig.base.json ./
COPY scripts/build-service.mjs scripts/
COPY libs libs
COPY ${WORKSPACE} ${WORKSPACE}
RUN node scripts/build-service.mjs ${WORKSPACE}

FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
ARG WORKSPACE
COPY --from=deps /app/package.json /app/package-lock.json ./
COPY --from=deps /app/libs/service-kit/package.json libs/service-kit/
COPY --from=deps /app/gateway/package.json gateway/
COPY --from=deps /app/frontend/package.json frontend/
COPY --from=deps /app/services services
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace ${WORKSPACE} --workspace libs/service-kit

FROM ${NODE_IMAGE} AS runtime
ARG WORKSPACE
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps --chown=root:root /app/node_modules node_modules
COPY --from=build --chown=root:root /app/${WORKSPACE}/dist ${WORKSPACE}/dist
COPY --chown=root:root ${WORKSPACE}/migration[s] ${WORKSPACE}/migrations
WORKDIR /app/${WORKSPACE}
# Patch the base image's OS packages, and drop the package managers bundled with the Node image (npm, corepack,
# yarn): the service only runs `node dist/main.js`, so they are unused attack surface and the source of most
# scanner findings. Then create the writable mount point for local file storage (notification-document
# STORAGE_DIR); the root FS stays read-only.
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:${PORT}/health/live || exit 1
CMD ["node", "--enable-source-maps", "dist/main.js"]
