#!/usr/bin/env bash
# The image as deployed: compose up with Postgres, migrations, then probe
# sign-in, OAuth discovery and the MCP challenge.
# ci runs it with the image loaded as ghcr.io/nycu-winlab/viewer:ci.
set -euo pipefail
# grep -c, not -q: -q stops reading at the first match, the writer gets
# SIGPIPE (curl exits 23) and pipefail fails the check on a good answer.
trap 'docker compose logs' EXIT

cat > .env <<ENV
VIEWER_VERSION=ci
VIEWER_PORT=3000
POSTGRES_PASSWORD=ci-$(openssl rand -hex 8)
BETTER_AUTH_URL=http://localhost:3000
BETTER_AUTH_SECRET=$(openssl rand -base64 32)
KEYCLOAK_ISSUER=https://auth.winlab.tw/realms/winlab
KEYCLOAK_CLIENT_ID=ci
KEYCLOAK_CLIENT_SECRET=ci
NEXTCLOUD_URL=https://nextcloud.example.com
NEXTCLOUD_USER=ci
NEXTCLOUD_APP_PASSWORD=ci
ENV
docker compose up -d --wait

docker compose logs migrate | grep -c "migrations applied" >/dev/null
test "$(curl -s -o /dev/null -w '%{http_code}' localhost:3000/files/00000000-0000-0000-0000-000000000000/1)" = 307
# The convert service has the stand-in fonts.
docker compose exec -T convert sh -c 'fc-match Calibri; fc-match 標楷體' | tee /dev/stderr | grep -c Carlito >/dev/null
test "$(curl -s -o /dev/null -w '%{http_code}' -X PUT localhost:3000/api/upload --data-binary x)" = 401
test "$(curl -s -o /dev/null -w "%{http_code}" localhost:3000/sign-in)" = 303
test "$(curl -s -o /dev/null -w '%{http_code}' localhost:3000/)" = 307
curl -sf localhost:3000/.well-known/oauth-protected-resource/mcp | grep -c '"resource":"http://localhost:3000/mcp"' >/dev/null
curl -sf localhost:3000/.well-known/oauth-authorization-server/api/auth | grep -c '"client_id_metadata_document_supported":true' >/dev/null
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST localhost:3000/mcp -H 'content-type: application/json' -d '{}')" = 401
curl -s -D - -o /dev/null -X POST localhost:3000/mcp -H 'content-type: application/json' -d '{}' | grep -ci 'www-authenticate: Bearer resource_metadata=' >/dev/null
echo "smoke passed"
