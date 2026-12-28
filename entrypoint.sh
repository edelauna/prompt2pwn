#!/bin/bash
set -e

# Root-side startup never resolves executables from the mounted client home.
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
CLIENT_PATH="/home/goose/.local/bin:/home/goose/.tunnelto/bin:$PATH"

setsid dockerd > /var/log/docker.log 2>&1 &
DOCKERD_PID=$!

# Ensure root home dirs persist — symlink into /home/goose which is volume-backed.
# This covers claude credentials and ctf-repl config when running as root.
mkdir -p /home/goose/.claude /home/goose/.config
for name in .claude .config; do
  if [ ! -e "/root/$name" ] || [ -L "/root/$name" ]; then
    ln -sfnT "/home/goose/$name" "/root/$name"
  fi
done

# Wait for dockerd to be ready
echo "Waiting for Docker daemon to start..."
timeout 30 bash -c 'until docker info >/dev/null 2>&1; do sleep 1; done'

# Detect host workspace owner UID/GID
HOST_UID=$(stat -c '%u' /workspace)
HOST_GID=$(stat -c '%g' /workspace)
echo "Running goose as UID ${HOST_UID}:${HOST_GID} to match host"

SUPP_GROUPS="${HOST_GID}"
if [ -S /var/run/docker.sock ]; then
    DOCKER_SOCK_GID=$(stat -c '%g' /var/run/docker.sock)
    if [ -n "$DOCKER_SOCK_GID" ] && [ "$DOCKER_SOCK_GID" != "$HOST_GID" ]; then
        SUPP_GROUPS="${HOST_GID},${DOCKER_SOCK_GID}"
    fi
fi

if [ -n "$GOOSE_LAUNCH_FILE" ]; then
    FULLPATH="/workspace/$GOOSE_LAUNCH_FILE"
    CONTEXT="$(dirname "$FULLPATH")"

    echo "Processing launch file: $GOOSE_LAUNCH_FILE"

    if [[ "$GOOSE_LAUNCH_FILE" =~ [Dd]ockerfile$ ]]; then
        IMAGE="$(basename "$CONTEXT")-launch"
        echo "Building Docker image: $IMAGE"
        docker build -f "$FULLPATH" -t "$IMAGE" "$CONTEXT"
        echo "Running container: $IMAGE"
        docker rm -f "$IMAGE" 2>/dev/null || true
        docker run -d --name "$IMAGE" "$IMAGE" tail -f /dev/null
    elif [[ "$GOOSE_LAUNCH_FILE" =~ \.(yaml|yml)$ ]]; then
        echo "Starting docker-compose: $GOOSE_LAUNCH_FILE"
        docker compose -f "$FULLPATH" up -d
    else
        echo "Warning: Unrecognized launch file format: $GOOSE_LAUNCH_FILE"
    fi
fi

# Drop privileges (unless called from root) - limits the ability of agents to rewrite network
if [ "$TOOL" = "claude" ]; then
  mkdir -p /home/goose/.local /home/goose/.cache /home/goose/.claude /home/goose/.npm /home/goose/.docker
  # Chown home dir itself so the user can create new dirs (e.g. npm cache, node)
  chown ${HOST_UID}:${HOST_GID} /home/goose /home/goose/.config
  # Don't recursively chown .cache — it contains ms-playwright browser binaries (GB of files)
  # which are already owned by UID 1000 from image seeding and only need to be executable.
  chown -R ${HOST_UID}:${HOST_GID} /home/goose/.local /home/goose/.claude /home/goose/.npm /home/goose/.docker
  chown ${HOST_UID}:${HOST_GID} /home/goose/.cache
elif [ "$TOOL" = "codex" ]; then
  mkdir -p /home/goose/.cache /home/goose/.codex /home/goose/.npm /home/goose/.local /home/goose/.docker
  chown ${HOST_UID}:${HOST_GID} /home/goose /home/goose/.config
  chown -R ${HOST_UID}:${HOST_GID} /home/goose/.cache /home/goose/.codex /home/goose/.npm /home/goose/.local /home/goose/.docker
else
  mkdir -p /home/goose/.docker
  chown -R ${HOST_UID}:${HOST_GID} /home/goose/.config/goose /home/goose/.docker
fi

# Configure tunnelto auth if key is provided (claude and codex only)
if [ "$TOOL" = "claude" ] || [ "$TOOL" = "codex" ]; then
  if [ -n "$TUNNELTO_AUTH_KEY" ]; then
    mkdir -p /home/goose/.tunnelto
    chown -R ${HOST_UID}:${HOST_GID} /home/goose/.tunnelto
    setpriv --reuid ${HOST_UID} --regid ${HOST_GID} --groups ${SUPP_GROUPS} \
      env PATH="$CLIENT_PATH" tunnelto set-auth --key "$TUNNELTO_AUTH_KEY" || \
      echo "Warning: tunnelto set-auth failed, tunnels may not authenticate"
  fi
fi

case "$TOOL" in
  claude|codex) client="$TOOL" ;;
  *) client=goose ;;
esac

# Bash backgrounds commands with SIGINT ignored. Restore it before exec so
# terminal Ctrl-C reaches the client as an interrupt, not a container stop.
/usr/bin/python3 -I -c 'import os, signal, sys; signal.signal(signal.SIGINT, signal.SIG_DFL); os.execvp(sys.argv[1], sys.argv[1:])' \
  setpriv --reuid "$HOST_UID" --regid "$HOST_GID" --groups "$SUPP_GROUPS" env PATH="$CLIENT_PATH" "$client" "$@" <&0 &
CHILD_PID=$!

trap 'WAIT_INTERRUPTED=1; kill -TERM "$CHILD_PID" 2>/dev/null || true' TERM
trap 'WAIT_INTERRUPTED=1' INT
while :; do
  WAIT_INTERRUPTED=0
  EXIT_CODE=0
  wait "$CHILD_PID" || EXIT_CODE=$?
  if [ "$WAIT_INTERRUPTED" -eq 0 ]; then break; fi
done

mapfile -t INNER_CONTAINERS < <(docker ps -q)
if (("${#INNER_CONTAINERS[@]}")); then
  docker stop --time 2 "${INNER_CONTAINERS[@]}" 2>/dev/null || true
fi
kill "$DOCKERD_PID" 2>/dev/null || true
wait "$DOCKERD_PID" || true
exit "$EXIT_CODE"
