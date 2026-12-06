FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/design-system/package.json packages/design-system/package.json
COPY projects/site/web/package.json projects/site/web/package.json
COPY projects/personal-agent/package.json projects/personal-agent/package.json
RUN npm ci

COPY packages/design-system/ packages/design-system/
COPY projects/personal-agent/ projects/personal-agent/
RUN npm run build -w @jasonkeung/personal-agent

FROM node:24-bookworm-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/design-system/package.json packages/design-system/package.json
COPY projects/site/web/package.json projects/site/web/package.json
COPY projects/personal-agent/package.json projects/personal-agent/package.json
RUN npm ci --omit=dev --workspace=@jasonkeung/personal-agent

FROM node:24-bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/jasonkeung/jasonkeung"
WORKDIR /app
ENV NODE_ENV=production PORT=3030 PERSONAL_AGENT_DATA_DIR=/app/.data
RUN mkdir .data && chown node:node .data
COPY --from=build /app/projects/personal-agent/dist/ ./dist/
COPY --from=prod-deps /app/node_modules/ ./node_modules/
COPY projects/personal-agent/migrations/ ./migrations/
COPY projects/personal-agent/package.json ./package.json
USER 1000
EXPOSE 3030
HEALTHCHECK --interval=30s --timeout=5s CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3030) + '/healthz').then(response => { if (!response.ok) process.exit(1) }).catch(() => process.exit(1))"]
CMD ["node", "dist/server/main.js"]
