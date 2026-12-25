FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/design-system/package.json packages/design-system/package.json
COPY projects/site/web/package.json projects/site/web/package.json
RUN npm ci

COPY packages/design-system/ packages/design-system/
COPY projects/site/web/ projects/site/web/

ARG VITE_API_URL
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
RUN npm run build

FROM nginx:stable-alpine
ARG GIT_SHA=
ARG SOURCE_COMMIT=
LABEL org.opencontainers.image.source="https://github.com/jasonkeung/jasonkeung"
COPY projects/site/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY projects/site/web/nginx-security-headers.conf /etc/nginx/security-headers.conf
COPY --from=build /app/projects/site/web/dist/ /usr/share/nginx/html/
RUN sha="${GIT_SHA:-${SOURCE_COMMIT:-unknown}}" \
    && printf '{"status":"ok","git_sha":"%s"}\n' "$sha" > /usr/share/nginx/html/version.json

EXPOSE 80
