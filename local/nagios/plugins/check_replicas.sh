#!/bin/bash
# Sonde Nagios : réplicas PRÊTS (readiness OK) d'un Deployment, lus dans Prometheus (kube-state-metrics)
#   check_replicas.sh <url_prometheus> <deployment> [nombre_attendu]
# nombre_attendu (facultatif) : nombre minimal de réplicas prêts attendus. Sans lui, on compare
# au nombre demandé dans le Deployment. Avec lui (ex. 3), un « kubectl scale --replicas=2 »
# fait aussi passer la sonde en WARNING : pratique pour la démonstration.
# Codes Nagios : 0 OK, 1 WARNING, 2 CRITICAL, 3 UNKNOWN
PROM="$1"
DEP="$2"
ATTENDU="$3"

valeur() {   # valeur <requête PromQL> -> nombre ou vide
  curl -fsS -m 10 --get "$PROM/api/v1/query" --data-urlencode "query=$1" 2>/dev/null \
    | jq -r '.data.result[0].value[1] // empty' 2>/dev/null
}

VOULU=$(valeur "kube_deployment_spec_replicas{deployment=\"$DEP\"}")
# Prêts = readinessProbe réussie (équivalent de status.readyReplicas).
# Repli sur "available" si la version de kube-state-metrics n'expose pas la métrique.
DISPO=$(valeur "kube_deployment_status_replicas_ready{deployment=\"$DEP\"}")
[ -z "$DISPO" ] && DISPO=$(valeur "kube_deployment_status_replicas_available{deployment=\"$DEP\"}")

if [ -z "$VOULU" ]; then
  echo "UNKNOWN - $DEP : pas de donnée dans Prometheus ($PROM)"
  exit 3
fi
DISPO=${DISPO:-0}
[ -n "$ATTENDU" ] && [ "$ATTENDU" -gt "$VOULU" ] && VOULU="$ATTENDU"
PERF="| prets=$DISPO;;;0 demandes=$VOULU;;;0"

if [ "$DISPO" -ge "$VOULU" ] && [ "$VOULU" -gt 0 ]; then
  echo "OK - $DEP : $DISPO/$VOULU réplicas prêts $PERF"
  exit 0
elif [ "$DISPO" -gt 0 ]; then
  echo "WARNING - $DEP : seulement $DISPO/$VOULU réplicas prêts $PERF"
  exit 1
else
  echo "CRITICAL - $DEP : aucun réplica prêt (0/$VOULU) $PERF"
  exit 2
fi
