#!/usr/bin/env bash
# Inicia Gestion Empresarial en macOS o Linux.
set -e
cd "$(dirname "$0")/SRC/Backend"
if ! command -v node >/dev/null 2>&1; then
  echo "No se encontro Node.js. Instala la version LTS desde https://nodejs.org"
  exit 1
fi
if [ ! -f .env ]; then
  cp .env.example .env
  echo "Se creo SRC/Backend/.env. Editalo, pega tu SUPABASE_DB_URL (o escribe SUPABASE_DB_URL=local para probar) y vuelve a ejecutar."
  exit 0
fi
[ -d node_modules ] || npm ci
echo "Abre http://localhost:3000 en el navegador. Ctrl+C para detener."
npm start
