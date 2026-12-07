#!/bin/sh
# Premier démarrage : remet Redis + quiz-live (3 réplicas) dans le cluster k3s.
# Ensuite c'est Jenkins qui déploie les nouvelles versions.
set -e
export KUBECONFIG=/tmp/kubeconfig

echo "[deploy] attente du cluster k3s..."
until [ -s /output/kubeconfig.yaml ]; do sleep 2; done
sed 's#https://127.0.0.1:6443#https://k3s:6443#' /output/kubeconfig.yaml > "$KUBECONFIG"
# Attendre que le nœud "quiz-node" (--node-name dans docker-compose.yml) soit enregistré puis prêt
NODE=quiz-node
until kubectl get node "$NODE" >/dev/null 2>&1; do sleep 3; done
kubectl wait --for=condition=Ready "node/$NODE" --timeout=300s

# Anciens nœuds (conteneur k3s recréé avant le nom fixe) : on les supprime.
# Kubernetes supprime alors leurs Pods et les recrée sur quiz-node.
for n in $(kubectl get nodes -o name | grep -v "^node/$NODE\$" || true); do
  echo "[deploy] suppression de l'ancien nœud $n"
  kubectl delete "$n" --wait=false
done

# Volumes du monitoring restés sur un ancien nœud (Pods bloqués en Pending) :
# on les recrée sur quiz-node (on perd seulement l'historique des métriques/logs).
for app in prometheus:prometheus-data loki:loki-data; do
  dep=${app%%:*}; pvc=${app#*:}
  pv=$(kubectl -n monitoring get pvc "$pvc" -o jsonpath='{.spec.volumeName}' 2>/dev/null || true)
  [ -n "$pv" ] || continue
  noeud=$(kubectl get pv "$pv" -o jsonpath='{.spec.nodeAffinity.required.nodeSelectorTerms[0].matchExpressions[0].values[0]}' 2>/dev/null || true)
  if [ -n "$noeud" ] && [ "$noeud" != "$NODE" ]; then
    echo "[deploy] volume $pvc sur l'ancien nœud $noeud : recréation"
    kubectl -n monitoring scale deployment "$dep" --replicas=0 || true
    kubectl -n monitoring delete pod -l app="$dep" --force --grace-period=0 >/dev/null 2>&1 || true
    kubectl -n monitoring delete pvc "$pvc" --timeout=120s || true
    kubectl delete pv "$pv" --wait=false >/dev/null 2>&1 || true
  fi
done

# Pods restés en Terminating sur un nœud supprimé : on force leur suppression
kubectl get pods -A --no-headers 2>/dev/null | awk '$4=="Terminating"{print $1" "$2}' | while read ns p; do
  kubectl -n "$ns" delete pod "$p" --force --grace-period=0 >/dev/null 2>&1 || true
done
# Attendre que le compte de service "default" existe (requis pour créer des Pods)
until kubectl get serviceaccount default >/dev/null 2>&1; do sleep 2; done

# Monitoring (Prometheus, Grafana, Loki, Alloy) : appliqué à chaque démarrage (idempotent)
echo "[deploy] monitoring : kubectl apply -f /k8s/monitoring"
kubectl apply -f /k8s/monitoring/
# (remet 1 réplica si un volume vient d'être recréé ci-dessus)
kubectl -n monitoring scale deployment prometheus loki --replicas=1

if kubectl get deployment quiz-live >/dev/null 2>&1; then
  echo "[deploy] quiz-live déjà présent : rien à faire"
  kubectl get pods -o wide
  exit 0
fi

echo "[deploy] déploiement de Redis et de $QUIZ_IMAGE"
kubectl apply -f /k8s/redis.yaml
sed "s|image: .*quiz-live:.*|image: $QUIZ_IMAGE|" /k8s/app.yaml | kubectl apply -f -
kubectl rollout status deployment/quiz-live --timeout=300s
kubectl get pods -o wide
echo "[deploy] OK : application sur http://localhost:30080"
