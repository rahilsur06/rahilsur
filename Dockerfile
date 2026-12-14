# syntax=docker/dockerfile:1

FROM node:20-alpine AS base
RUN apk add --no-cache libc6-compat openssl
WORKDIR /app

# 1. Install all dependencies (--ignore-scripts avoids postinstall before COPY prisma/schema.prisma)
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

# 2. Install production-only dependencies for a minimal runtime image
FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

# 3. Build Next.js 16 production bundle + Prisma Client
# Pass --build-arg PRISMA_SCHEMA=prisma/schema.postgres.prisma for PostgreSQL single-tenant builds.
FROM base AS builder
ARG PRISMA_SCHEMA=prisma/schema.prisma
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

COPY --from=deps /app/node_modules ./node_modules
COPY . .

RUN if [ "$PRISMA_SCHEMA" != "prisma/schema.prisma" ] && [ -f "$PRISMA_SCHEMA" ]; then \
      cp "$PRISMA_SCHEMA" prisma/schema.prisma; \
    fi \
 && case "$PRISMA_SCHEMA" in \
      *postgres*) export DATABASE_URL="postgresql://placeholder:placeholder@127.0.0.1:5432/infocloud?schema=public" ;; \
      *) export DATABASE_URL="file:./dev.db" ;; \
    esac \
 && npx prisma generate \
 && npx next build

# 4. Production runtime stage running as non-root nextjs user
FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

RUN addgroup --system --gid 1001 nodejs \
 && adduser --system --uid 1001 nextjs

COPY --from=prod-deps --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder --chown=nextjs:nodejs /app/node_modules/@prisma/client ./node_modules/@prisma/client
COPY --from=builder --chown=nextjs:nodejs /app/package.json ./package.json
COPY --from=builder --chown=nextjs:nodejs /app/next.config.ts ./next.config.ts
COPY --from=builder --chown=nextjs:nodejs /app/tsconfig.json ./tsconfig.json
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/prisma ./prisma
COPY --from=builder --chown=nextjs:nodejs /app/.next ./.next

USER nextjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["./node_modules/.bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]
