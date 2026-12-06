#!/bin/bash
# Sonde Nagios : réplicas disponibles d'un Deployment, lus dans Prometheus (kube-state-metrics)
#   check_replicas.sh <url_prometheus> <deployment>
# Codes Nagios : 0 OK, 1 WARNING, 2 CRITICAL, 3 UNKNOWN
PROM="$1"
DEP="$2"

valeur() {   # valeur <requête PromQL> -> nombre ou vide
  curl -fsS -m 10 --get "$PROM/api/v1/query" --data-urlencode "query=$1" 2>/dev/null \
    | jq -r '.data.result[0].value[1] // empty' 2>/dev/null
}

VOULU=$(valeur "kube_deployment_spec_replicas{deployment=\"$DEP\"}")
DISPO=$(valeur "kube_deployment_status_replicas_available{deployment=\"$DEP\"}")

if [ -z "$VOULU" ]; then
  echo "UNKNOWN - $DEP : pas de donnée dans Prometheus ($PROM)"
  exit 3
fi
DISPO=${DISPO:-0}
PERF="| disponibles=$DISPO;;;0 demandes=$VOULU;;;0"

if [ "$DISPO" -ge "$VOULU" ] && [ "$VOULU" -gt 0 ]; then
  echo "OK - $DEP : $DISPO/$VOULU réplicas disponibles $PERF"
  exit 0
elif [ "$DISPO" -gt 0 ]; then
  echo "WARNING - $DEP : seulement $DISPO/$VOULU réplicas disponibles $PERF"
  exit 1
else
  echo "CRITICAL - $DEP : aucun réplica disponible (0/$VOULU) $PERF"
  exit 2
fi
