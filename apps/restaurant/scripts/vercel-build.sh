#!/bin/sh
set -eu

# Convex 1.52 prefers Vercel OIDC even with a configured preview key.
# This project's token request returns 404. Prefer the preview key when
# present, leaving production and OIDC-only deployments unchanged.
if [ "${VERCEL_ENV:-}" = preview ]; then
  case "${CONVEX_DEPLOY_KEY:-}" in
    preview:*) unset CONVEX_DEPLOY_CONFIG ;;
  esac
fi

exec pnpm exec convex deploy --cmd 'turbo run build'
