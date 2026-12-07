#!/usr/bin/env bash
# Установка orchestrator на Linux-ВМ (Ubuntu/Debian).
# Использование:
#   controller: sudo ./setup.sh controller
#   agent:      sudo ./setup.sh agent <NODE_ID> <ADVERTISE_IP> <CONTROLLER_IP>
set -euo pipefail

ROLE="${1:-}"
APP_DIR=/opt/orchestrator
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"

if ! command -v node >/dev/null; then
  echo "[setup] installing Node.js 20..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

id -u orchestrator >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin orchestrator

mkdir -p "$APP_DIR"
cp -r "$SRC_DIR"/{controller,agent,payload,package.json} "$APP_DIR"/
chown -R orchestrator:orchestrator "$APP_DIR"

case "$ROLE" in
  controller)
    cp "$SRC_DIR/deploy/controller.service" /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable --now controller
    echo "[setup] controller started on :8080"
    ;;
  agent)
    NODE_ID="${2:?NODE_ID required}"
    ADVERTISE_IP="${3:?ADVERTISE_IP required}"
    CONTROLLER_IP="${4:?CONTROLLER_IP required}"
    sed -e "s/CHANGE_ME_NODE_ID/$NODE_ID/" \
        -e "s/CHANGE_ME_ADVERTISE/$ADVERTISE_IP/" \
        -e "s/CHANGE_ME_CONTROLLER/$CONTROLLER_IP/" \
        "$SRC_DIR/deploy/agent.service" > /etc/systemd/system/agent.service
    systemctl daemon-reload
    systemctl enable --now agent
    echo "[setup] agent $NODE_ID started, advertises $ADVERTISE_IP:9090 -> $CONTROLLER_IP:8080"
    ;;
  *)
    echo "usage: $0 controller | agent <NODE_ID> <ADVERTISE_IP> <CONTROLLER_IP>"
    exit 1
    ;;
esac