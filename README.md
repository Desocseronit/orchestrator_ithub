# Orchestrator — отказоустойчивая среда выполнения приложений

Самодельный оркестратор без контейнеризации и систем оркестрации (Docker/K8s).
Три сервиса на Node.js:

- **controller** — service discovery, балансировщик, reconcile-цикл, `/status`
- **agent** — запускает/останавливает реплики payload через `child_process`
- **payload** — эмулирует полезную нагрузку (HTTP + `/metrics`)

Состояние хранится в памяти (без БД). Конфиги реплик не хранятся на агентах —
контроллер передаёт их в теле запроса `/start`.

## Требования

- Node.js 18+ (встроенный `fetch`)
- Linux (Ubuntu/Debian) для systemd-развёртывания, либо Windows для локального демо

## Быстрый старт на одной машине

```bash
# терминал 1 — контроллер
CONTROLLER_PORT=8080 DESIRED_REPLICAS=2 node controller/index.js

# терминал 2 — агент node-1
NODE_ID=node-1 AGENT_PORT=9090 ADVERTISE_ADDR=127.0.0.1 node agent/index.js

# терминал 3 — агент node-2 (имитация второй ноды)
NODE_ID=node-2 AGENT_PORT=9091 ADVERTISE_ADDR=127.0.0.1 node agent/index.js