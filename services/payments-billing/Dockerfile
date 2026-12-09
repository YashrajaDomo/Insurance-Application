# Dockerfile for the PAYMENTS-BILLING microservice (port 4005)
# Build from the REPO ROOT (the service needs libs/ and the root package-lock.json):
#   docker build -f services/payments-billing/Dockerfile -t insurance/payments-billing:1.0.0 .

# ---------- Stage 1: install dependencies and compile TypeScript ----------
FROM node:22-alpine AS build
WORKDIR /app

# Copy only package files first, so Docker caches "npm ci" until dependencies change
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

# Copy the source code and build it into dist/main.js
COPY tsconfig.base.json ./
COPY scripts/build-service.mjs scripts/
COPY libs libs
COPY services/payments-billing services/payments-billing
RUN node scripts/build-service.mjs services/payments-billing

# ---------- Stage 2: keep only production dependencies ----------
FROM build AS prod-deps
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    --workspace services/payments-billing --workspace libs/service-kit

# ---------- Stage 3: small final image that only runs the service ----------
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
ENV PORT=4005
WORKDIR /app

COPY --from=prod-deps /app/node_modules node_modules
COPY --from=build /app/services/payments-billing/dist services/payments-billing/dist
COPY services/payments-billing/migrations services/payments-billing/migrations

WORKDIR /app/services/payments-billing
# Do not run as root
USER node
EXPOSE 4005
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD wget -qO- http://127.0.0.1:${PORT}/health/live || exit 1
CMD ["node", "--enable-source-maps", "dist/main.js"]
