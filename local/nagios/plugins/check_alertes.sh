#!/bin/bash
# Sonde Nagios : alertes Prometheus en cours (règles de k8s/monitoring/prometheus.yaml)
#   check_alertes.sh <url_prometheus>
# OK si aucune alerte, WARNING si alerte "warning", CRITICAL si alerte "critical"
PROM="$1"

JSON=$(curl -fsS -m 10 "$PROM/api/v1/alerts" 2>/dev/null) || {
  echo "UNKNOWN - Prometheus injoignable ($PROM)"
  exit 3
}

ACTIVES=$(jq -r '[.data.alerts[] | select(.state == "firing")]' <<<"$JSON")
N=$(jq 'length' <<<"$ACTIVES")
NOMS=$(jq -r 'map(.labels.alertname) | unique | join(", ")' <<<"$ACTIVES")

if [ "$N" -eq 0 ]; then
  echo "OK - aucune alerte Prometheus | alertes=0;;;0"
  exit 0
elif jq -e 'any(.[]; .labels.severity == "critical")' <<<"$ACTIVES" >/dev/null; then
  echo "CRITICAL - $N alerte(s) : $NOMS | alertes=$N;;;0"
  exit 2
else
  echo "WARNING - $N alerte(s) : $NOMS | alertes=$N;;;0"
  exit 1
fi
