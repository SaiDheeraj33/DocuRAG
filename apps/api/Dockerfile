# API + ingestion worker. Build from the repo root:
#   docker build -f apps/api/Dockerfile .
FROM node:22-slim AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm ci --workspace @docurag/api --workspace @docurag/shared
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build -w @docurag/api \
  && npm prune --omit=dev --workspace @docurag/api --workspace @docurag/shared

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /repo/apps/api
COPY --from=build /repo/node_modules /repo/node_modules
COPY --from=build /repo/apps/api/dist ./dist
COPY --from=build /repo/apps/api/migrations ./migrations
COPY --from=build /repo/apps/api/package.json ./
# Local-disk file store (docker compose). Hosted deployments use S3 instead.
RUN mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 4000
CMD ["node", "dist/index.js"]
