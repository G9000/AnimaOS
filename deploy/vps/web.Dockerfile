FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS web
COPY --from=oven/bun:1.4.3@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /build
COPY . .
ENV CI=1
RUN bun install --frozen-lockfile
RUN bun run --filter @animaos/sdk build
RUN bun run --filter @animaos/web build

FROM caddy:2.10.2-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d
COPY --from=web /build/apps/web/dist /srv
COPY deploy/vps/Caddyfile /etc/caddy/Caddyfile
