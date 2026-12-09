# Shared loader for private network addresses. Source it, do not execute it.
#
#   . "$PROJECT_ROOT/scripts/lib/network-env.sh"
#   load_network_env "$PROJECT_ROOT"
#   require_net PI_LAN_IP KINDLE_IP
#
# Reads <root>/network.local.env (gitignored; template: network.example.env).
# Variables already set in the environment win over the file.
# Works in both sh and bash.

load_network_env() {
    _ne_file="${NETWORK_ENV_FILE:-$1/network.local.env}"
    [ -f "$_ne_file" ] || return 0
    while IFS='=' read -r _ne_k _ne_v || [ -n "$_ne_k" ]; do
        case "$_ne_k" in ''|'#'*) continue ;; esac
        case "$_ne_k" in *[!A-Za-z0-9_]*) continue ;; esac
        _ne_v="${_ne_v%\"}"; _ne_v="${_ne_v#\"}"
        eval "_ne_cur=\${$_ne_k:-}"
        [ -n "$_ne_cur" ] || export "$_ne_k=$_ne_v"
    done < "$_ne_file"
}

# require_net VAR... : exit with a clear message naming the first missing one.
require_net() {
    for _ne_name in "$@"; do
        eval "_ne_cur=\${$_ne_name:-}"
        case "$_ne_cur" in
            ''|'<'*)
                echo "ERROR: $_ne_name is not set. Copy network.example.env to network.local.env and fill it in (or export $_ne_name)." >&2
                exit 1 ;;
        esac
    done
}
