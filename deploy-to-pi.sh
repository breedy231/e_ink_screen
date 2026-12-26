#!/bin/bash
# Deploy dashboard server code to Raspberry Pi and restart the service.
# Usage: ./deploy-to-pi.sh [--preview] [--no-restart] [--skip-install] [--setup-auto-deploy]
#
# This syncs the server/ directory to the Pi and restarts the systemd service.
# After restart, fetches the generated dashboard image back so you can view it locally.
#
# With --setup-auto-deploy: sets up the Pi to automatically pull from GitHub
# every 15 minutes, so you never need to manually deploy again.

set -e

# md5 lives in /sbin, which scheduled jobs often leave out of PATH.
export PATH="$PATH:/usr/sbin:/sbin"

PI_HOST="pi"  # SSH alias from ~/.ssh/config
PI_DIR="dashboard-server/server"
LOCAL_DIR="server/"
PROJECT_ROOT="$(cd "$(dirname "$0")" && pwd)"
. "$PROJECT_ROOT/scripts/lib/network-env.sh"
load_network_env "$PROJECT_ROOT"
PREVIEW_DIR="$PROJECT_ROOT/test-images"

# Parse args
RESTART=true
PREVIEW=false
SKIP_INSTALL=false
for arg in "$@"; do
    case $arg in
        --no-restart) RESTART=false ;;
        --preview) PREVIEW=true ;;
        --skip-install) SKIP_INSTALL=true ;;
        --setup-auto-deploy) SETUP_AUTO=true ;;
        --help|-h)
            echo "Usage: ./deploy-to-pi.sh [--preview] [--no-restart] [--skip-install] [--setup-auto-deploy]"
            echo ""
            echo "  --preview            Fetch the generated dashboard image back and open it"
            echo "  --no-restart         Sync files but don't restart the service"
            echo "  --skip-install       Keep the Pi's packages even if package-lock.json changed"
            echo "  --setup-auto-deploy  Set up Pi to auto-pull from GitHub (one-time setup)"
            exit 0
            ;;
    esac
done

# Handle auto-deploy setup
if [ "${SETUP_AUTO:-false}" = true ]; then
    echo "=== Setting up auto-deploy on Pi ==="
    echo "This will configure the Pi to automatically pull from GitHub daily at 6am."
    echo "After setup, merging a PR to main will auto-deploy by the next morning."
    echo ""
    ssh "$PI_HOST" 'bash -s' < "$PROJECT_ROOT/pi/setup-auto-deploy.sh"
    exit 0
fi

echo "=== Deploy to Pi ==="

# 1. Install changed packages, before any code is copied.
# The Pi keeps a stamp of the lockfile its packages were installed from. If it
# differs, install into a staging folder first: if that fails, nothing on the Pi
# has changed and the running packages are untouched.
STAMP="node_modules/.deployed-lock-md5"
STAGE_DIR="dashboard-server/.deps-next"
LOCAL_LOCK_HASH=$(md5 -q "$PROJECT_ROOT/${LOCAL_DIR}package-lock.json")
REMOTE_LOCK_HASH=$(ssh "$PI_HOST" "cat ~/$PI_DIR/$STAMP 2>/dev/null || echo none")
SWAP_DEPS=false

if [ "$LOCAL_LOCK_HASH" = "$REMOTE_LOCK_HASH" ]; then
    echo "Packages: up to date"
elif [ "$SKIP_INSTALL" = true ]; then
    echo "WARNING: package-lock.json changed, but --skip-install leaves the Pi's packages as they are"
else
    echo "package-lock.json changed, installing packages on the Pi (can take a while) ..."
    ssh "$PI_HOST" "rm -rf ~/$STAGE_DIR && mkdir -p ~/$STAGE_DIR"
    rsync -az "$PROJECT_ROOT/${LOCAL_DIR}package.json" "$PROJECT_ROOT/${LOCAL_DIR}package-lock.json" "$PI_HOST:~/$STAGE_DIR/"
    # canvas has no ready-made build for the Pi, so it is compiled there. Its SVG part needs a newer
    # librsvg than Raspbian 11 has; the server draws no SVGs, so that part is left out.
    if ! ssh "$PI_HOST" "cd ~/$STAGE_DIR && GYP_DEFINES=with_rsvg=false npm ci --omit=dev && echo $LOCAL_LOCK_HASH > $STAMP"; then
        echo "ERROR: package install failed. Nothing was deployed and the service was not restarted."
        echo "To deploy code only, with the Pi's current packages: ./deploy-to-pi.sh --skip-install"
        exit 1
    fi
    SWAP_DEPS=true
fi

# 2. Sync server code
echo -n "Syncing server/ -> pi:~/$PI_DIR ... "
rsync -az --delete \
    --exclude 'node_modules' \
    --exclude 'node_modules.prev' \
    --exclude 'cache' \
    --exclude '*.log' \
    "$PROJECT_ROOT/$LOCAL_DIR" \
    "$PI_HOST:~/$PI_DIR/"
echo "done"

if [ "$SWAP_DEPS" = true ]; then
    # Keep the old packages as node_modules.prev for a quick way back.
    echo -n "Switching to the new packages ... "
    ssh "$PI_HOST" "cd ~/$PI_DIR && rm -rf node_modules.prev && { [ ! -d node_modules ] || mv node_modules node_modules.prev; } && mv ~/$STAGE_DIR/node_modules node_modules && rm -rf ~/$STAGE_DIR"
    echo "done"
fi

# 3. Restart service
if [ "$RESTART" = true ]; then
    echo -n "Restarting kindle-dashboard service ... "
    ssh "$PI_HOST" "sudo systemctl restart kindle-dashboard"
    echo "done"

    # Wait for service to be ready
    sleep 2

    # Verify it's running
    STATUS=$(ssh "$PI_HOST" "sudo systemctl is-active kindle-dashboard" 2>/dev/null || echo "unknown")
    if [ "$STATUS" = "active" ]; then
        echo "Service status: active"
        # "active" only means the process exists. Ask it for its health too.
        if ssh "$PI_HOST" 'for i in $(seq 1 30); do curl -sf -m 5 -o /dev/null http://localhost:3000/health && exit 0; sleep 2; done; exit 1'; then
            echo "Health check: OK"
        else
            echo "ERROR: the service runs but /health does not answer." >&2
            echo "Check logs: ssh pi 'sudo journalctl -u kindle-dashboard -n 20'" >&2
            exit 1
        fi
        # Check Discord webhook configuration
        DISCORD_SET=$(ssh "$PI_HOST" "grep -q DISCORD_WEBHOOK_URL ~/dashboard-server/.env 2>/dev/null && echo yes || echo no")
        if [ "$DISCORD_SET" = "yes" ]; then
            echo "Discord notifications: configured"
        else
            echo "Discord notifications: not configured (add DISCORD_WEBHOOK_URL to ~/dashboard-server/.env)"
        fi
    else
        echo "WARNING: Service status: $STATUS"
        echo "Check logs: ssh pi 'sudo journalctl -u kindle-dashboard -n 20'"
        exit 1
    fi
fi

# 4. Preview - fetch the dashboard image back and open it
if [ "$PREVIEW" = true ]; then
    require_net PI_LAN_IP
    echo -n "Fetching dashboard preview from Pi ... "
    PREVIEW_FILE="$PREVIEW_DIR/pi_preview_$(date +%Y-%m-%d_%H-%M-%S).png"
    # Retry a few times since the server may still be starting up
    for i in 1 2 3; do
        if curl -sf -o "$PREVIEW_FILE" --connect-timeout 3 --max-time 15 "http://${PI_LAN_IP}:3000/dashboard"; then
            echo "done -> $PREVIEW_FILE"
            open "$PREVIEW_FILE"
            break
        fi
        if [ "$i" -lt 3 ]; then
            echo -n "retry ... "
            sleep 2
        else
            echo "failed (server may still be starting - try: curl http://${PI_LAN_IP}:3000/dashboard -o preview.png)"
        fi
    done
fi

echo "=== Deploy complete ==="
