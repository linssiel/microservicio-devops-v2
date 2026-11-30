#!/usr/bin/env bash
# Genera tráfico de prueba (aciertos y errores) para que el dashboard muestre datos.
#
#   ./scripts/generate-traffic.sh                      # contra http://localhost:3000, 60 s
#   ./scripts/generate-traffic.sh http://localhost:3000 120
set -euo pipefail

BASE_URL="${1:-http://localhost:3000}"
DURATION="${2:-60}"
END=$((SECONDS + DURATION))

echo "Generando tráfico en ${BASE_URL} durante ${DURATION}s (Ctrl+C para detener)..."

while [[ "$SECONDS" -lt "$END" ]]; do
  # Peticiones correctas
  curl -s -o /dev/null "${BASE_URL}/health"
  curl -s -o /dev/null -X POST "${BASE_URL}/api/discount" \
    -H 'Content-Type: application/json' \
    -d '{"amount":250,"tier":"PREMIUM","couponCode":"SUMMER20"}'
  curl -s -o /dev/null -X POST "${BASE_URL}/api/validate-order" \
    -H 'Content-Type: application/json' \
    -d '{"customerEmail":"cliente@duoc.cl","items":[{"sku":"A1","quantity":1,"price":10}]}'

  # Errores 400 y 404 (aparecen en el panel de errores y en los logs como warn)
  if [[ $((RANDOM % 3)) -eq 0 ]]; then
    curl -s -o /dev/null -X POST "${BASE_URL}/api/discount" \
      -H 'Content-Type: application/json' -d '{"amount":"abc","tier":"VIP"}'
    curl -s -o /dev/null "${BASE_URL}/ruta-que-no-existe"
  fi
  sleep 0.3
done

echo "Listo."
