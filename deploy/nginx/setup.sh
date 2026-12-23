#!/bin/sh
# Writes .env with new secrets. Usage: ./setup.sh panel.example.com
set -e
cd "$(dirname "$0")"
[ -n "$1" ] || { echo "Usage: ./setup.sh panel.example.com" >&2; exit 1; }
[ ! -e .env ] || { echo ".env exists already. It holds the database password, so it is not replaced." >&2; exit 1; }
umask 077
cat > .env <<ENV
PANEL_HOST=$1
POSTGRES_PASSWORD=$(openssl rand -hex 24)
AUTH_SECRET=$(openssl rand -hex 32)
SHARED_GATEWAY_BASIC_AUTH=$(printf 'supabase:%s' "$(openssl rand -hex 24)" | base64 -w0)
ENV
echo "Wrote $(pwd)/.env"
