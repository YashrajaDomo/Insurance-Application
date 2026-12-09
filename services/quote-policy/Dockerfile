# Dockerfile for the QUOTE-POLICY microservice (port 4003)
# Build from the REPO ROOT (the service needs libs/ and the root package-lock.json):
#   docker build -f services/quote-policy/Dockerfile -t insurance/quote-policy:1.0.0 .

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
COPY services/quote-policy services/quote-policy
RUN node scripts/build-service.mjs services/quote-policy

# ---------- Stage 2: keep only production dependencies ----------
FROM build AS prod-deps
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    --workspace services/quote-policy --workspace libs/service-kit

# ---------- Stage 3: small final image that only runs the service ----------
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
ENV PORT=4003
WORKDIR /app

COPY --from=prod-deps /app/node_modules node_modules
COPY --from=build /app/services/quote-policy/dist services/quote-policy/dist
COPY services/quote-policy/migrations services/quote-policy/migrations

WORKDIR /app/services/quote-policy
# Do not run as root
USER node
EXPOSE 4003
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD wget -qO- http://127.0.0.1:${PORT}/health/live || exit 1
CMD ["node", "--enable-source-maps", "dist/main.js"]
