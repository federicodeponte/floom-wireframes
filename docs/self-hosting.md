# Self-Hosting Guide

Deploy Floom Docker on your own server with Docker, nginx, and TLS.

## Prerequisites

- Linux server (Ubuntu 22.04+, Debian 12+, or similar)
- Docker 24+ with the daemon running
- A domain name with DNS access (e.g. `docker.example.com`)
- nginx and certbot installed, or Caddy/Traefik as alternatives

## 1. Clone and Configure

```bash
git clone https://github.com/floomhq/floom-docker.git /opt/floom-docker
cd /opt/floom-docker
```

Create a `.env` file:

```bash
cat > .env <<'EOF'
AUTH_PASSWORD=your-strong-password-here
PUBLIC_URL=https://docker.example.com
HOST_PORT=3150
HOST_BIND=127.0.0.1
RUNNER_MEMORY=512m
RUNNER_CPUS=1
RUNNER_TIMEOUT=300000
RUNNER_NETWORK=bridge
BUILD_TIMEOUT=600000
# Optional branding (can also be set via the admin UI at #/branding):
# BRAND_NAME=My Platform
# BRAND_PRIMARY=#059669
EOF
```

`HOST_BIND=127.0.0.1` keeps the server off the public internet. nginx handles external traffic with TLS.

`HOST_PORT=3150` (or any free port) is the port published on the host. Pick one that does not conflict with other services.

`PUBLIC_URL` is the externally-facing base URL of the instance. It is used to build OAuth callback URIs (for the Google / Slack / GitHub / Microsoft / Notion integrations on the Connections page). Set it to your real HTTPS URL before configuring any OAuth provider, otherwise the callback will not match what you registered on the provider's developer portal.

### Environment Variables Reference

| Variable | Default | Description |
|----------|---------|-------------|
| `AUTH_PASSWORD` | (required) | Shared login password. Server refuses to start without it. |
| `PUBLIC_URL` | (unset) | Public base URL, used for OAuth callback URIs. Set in production. |
| `HOST_PORT` | `3000` | Port published on the host |
| `HOST_BIND` | `127.0.0.1` | Host interface to bind. `127.0.0.1` keeps it behind your reverse proxy. |
| `BIND_HOST` | `0.0.0.0` | Interface the Hono server binds to inside the container |
| `PORT` | `3000` | Port the server listens on inside the container |
| `DATA_DIR` | `/data` | Where SQLite DB + app code are stored (Docker volume) |
| `RUNNER_MEMORY` | `512m` | Memory limit per run container |
| `RUNNER_CPUS` | `1` | CPU limit per run container |
| `RUNNER_TIMEOUT` | `300000` | Run timeout in ms |
| `RUNNER_NETWORK` | `bridge` | Docker network mode for run containers |
| `BUILD_TIMEOUT` | `600000` | Docker image build timeout in ms |
| `BRAND_NAME` | `Floom Docker` | Product name shown in the UI and document title |
| `BRAND_LOGO_TEXT` | `Floom Docker` | Wordmark text next to the logo |
| `BRAND_LOGO` | (unset) | Raw SVG string for a custom logo |
| `BRAND_PRIMARY` | `#059669` | Primary accent color |
| `BRAND_BG` | `#fafaf7` | Page background color |

## 2. Start the Container

```bash
docker compose up -d --build
```

Verify it is running:

```bash
curl http://127.0.0.1:3150/api/health
# {"ok":true,"service":"floom-docker","version":"0.0.1",...}
```

## 3. DNS

Create an A record pointing your subdomain to your server's public IP:

```
docker.example.com  A  <your-server-ip>
```

Wait for DNS propagation (usually a few minutes).

## 4. nginx Configuration

Create an nginx vhost. This is a reference config adapted from the one shipped in `deploy/nginx/`:

```nginx
server {
  server_name docker.example.com;

  # Large request bodies for app deploys (zips can be MBs).
  client_max_body_size 100m;

  location / {
    proxy_pass http://127.0.0.1:3150;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    # App runs and deploys can be long.
    proxy_read_timeout 600s;
    proxy_send_timeout 600s;
  }

  listen 80;
}
```

Save as `/etc/nginx/sites-available/docker.example.com` (or the equivalent for your distro), then enable and reload:

```bash
ln -s /etc/nginx/sites-available/docker.example.com /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
```

## 5. TLS with Certbot

```bash
certbot --nginx -d docker.example.com
```

Certbot rewrites the nginx config to add `listen 443 ssl`, certificates, and an HTTP-to-HTTPS redirect. See `deploy/nginx/docker.floom.dev.conf` for the final shape.

## 6. Verify

```bash
curl https://docker.example.com/api/health
# {"ok":true,"service":"floom-docker","version":"0.0.1",...}
```

Open `https://docker.example.com` in a browser. You will see the login page. Enter the password from your `.env` file.

## 7. Deploy Your First App

From the dashboard, or via curl:

```bash
curl -X POST https://docker.example.com/api/auth/login \
  -H "Content-Type: application/json" \
  -c cookies.txt \
  -d '{"password":"your-strong-password-here"}'

curl -X POST https://docker.example.com/api/apps \
  -H "Content-Type: application/json" \
  -b cookies.txt \
  -d '{
    "code": "def run(name: str):\n    return {\"greeting\": f\"Hello, {name}!\"}\n",
    "manifest": {
      "name": "Hello World",
      "description": "Simple greeter",
      "inputs": [{"name": "name", "type": "text", "label": "Your name", "required": true}],
      "outputs": [{"name": "greeting", "type": "text", "label": "Greeting"}],
      "manifest_version": "1.0"
    }
  }'
```

## Updating

```bash
cd /opt/floom-docker
git pull
docker compose up -d --build
```

The SQLite database and app data persist in the `floom-data` Docker volume across rebuilds.

## Data

All state lives in the `floom-data` Docker volume:

- `floom.db` -- SQLite database (apps, runs, secrets, folders)
- `apps/` -- app code directories, one per app, versioned subdirectories (`v1/`, `v2/`, ...)
- `cookie_secret` -- HMAC signing key for session cookies (auto-generated on first run)

To back up:

```bash
docker compose stop
docker run --rm -v floom-data:/data -v $(pwd):/backup alpine tar czf /backup/floom-backup.tar.gz -C /data .
docker compose start
```

## Caddy Alternative

If you prefer Caddy over nginx, the Caddyfile is simpler:

```
docker.example.com {
  reverse_proxy 127.0.0.1:3150
}
```

Caddy handles TLS automatically.
