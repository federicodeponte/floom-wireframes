# Floom Docker -- self-hosted app runner
# Builds the server and web, bundles them into a single image.

# ---- Stage 1: build web ----
FROM node:20-alpine AS web-build
WORKDIR /web
COPY web/package.json web/package-lock.json* ./
RUN npm install
COPY web/ ./
RUN npm run build

# ---- Stage 2: build server ----
FROM node:20-alpine AS server-build
WORKDIR /server
COPY server/package.json server/package-lock.json* ./
RUN npm install
COPY server/ ./
RUN npm run build

# ---- Stage 3: runtime ----
FROM node:20-alpine AS runtime

# docker-cli is required so the server can talk to the host Docker daemon
# via the mounted /var/run/docker.sock. dockerode uses the socket directly,
# but docker-cli is useful for debugging from inside the container.
RUN apk add --no-cache docker-cli

WORKDIR /app

# Server deps (production only)
COPY server/package.json server/package-lock.json* ./server/
RUN cd server && npm install --omit=dev

# Compiled server
COPY --from=server-build /server/dist ./server/dist

# Built web assets (served as static files by Hono)
COPY --from=web-build /web/dist ./web/dist

# Entrypoints that get baked into every app image (one per runtime)
COPY server/src/lib/entrypoint.py ./server/dist/lib/entrypoint.py
COPY server/src/lib/entrypoint.mjs ./server/dist/lib/entrypoint.mjs

# Floom SDK compatibility shim for python apps (from floom import app, context)
COPY server/src/lib/floom_shim.py ./server/dist/lib/floom_shim.py

ENV NODE_ENV=production
ENV DATA_DIR=/data
ENV PORT=3000
ENV BIND_HOST=0.0.0.0

EXPOSE 3000
VOLUME ["/data"]

CMD ["node", "server/dist/index.js"]
