#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 OpenMasjid-Solutions
# =============================================================================
# OpenMasjidOS Installer
# =============================================================================
#
# This script installs OpenMasjidOS on your server — a free, open-source
# platform that lets any masjid run useful software on their own hardware.
#
# What this script does:
#   1. Checks that you are running as root (or with sudo)
#   2. Detects your operating system and CPU architecture
#   3. Installs curl (if missing) and Docker if they are not already present
#   4. Creates the data directory at /opt/openmasjid
#   5. Writes the core docker-compose.yml
#   6. Pulls the OpenMasjidOS image and starts the service
#   7. Waits for the service to become healthy
#   8. Prints the URL where you can open the dashboard
#
# This script is safe to re-run — it will upgrade an existing install
# without breaking it or losing your data.
#
# Usage (works whether your system has curl OR wget — no need to install one first):
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/OpenMasjid-Solutions/OpenMasjidOS/master/install.sh || wget -qO- https://raw.githubusercontent.com/OpenMasjid-Solutions/OpenMasjidOS/master/install.sh)"
#
# If you prefer to inspect before running (recommended!):
#   curl -fsSL https://raw.githubusercontent.com/OpenMasjid-Solutions/OpenMasjidOS/master/install.sh -o install.sh   # or: wget -O install.sh <same URL>
#   less install.sh      # read it first
#   bash install.sh      # then run it
#
# =============================================================================

set -euo pipefail

# -----------------------------------------------------------------------------
# Constants — change these if you need a non-standard setup
# -----------------------------------------------------------------------------
PORT=80
# The dashboard is served over HTTPS on this port; PORT (80) is the HTTP front
# door that redirects to it (and answers the health check + the Fabric API).
TLS_PORT=443
# Range of host ports for per-app HTTPS proxies (apps that need a secure context,
# i.e. Stripe apps). Each such app is assigned one port from this range.
APP_TLS_MIN=8443
APP_TLS_MAX=8452
DATA_DIR=/opt/openmasjid
CORE_REPO=ghcr.io/openmasjid-solutions/openmasjid-core
# Default for a FRESH install. `--channel dev` selects Development instead, and on an
# existing box `resolve_image` keeps whatever tag is already in the compose file — see
# below, because getting this wrong silently moves a masjid between channels.
IMAGE="${CORE_REPO}:latest"
COMPOSE_PROJECT=openmasjid

# Colour codes — we check for terminal support before using them
if [ -t 1 ]; then
  # $'...' syntax makes bash interpret \033 as the real ESC character at
  # assignment time, so both echo and printf output correct ANSI sequences.
  CLR_GREEN=$'\033[0;32m'
  CLR_YELLOW=$'\033[1;33m'
  CLR_RED=$'\033[0;31m'
  CLR_CYAN=$'\033[0;36m'
  CLR_BOLD=$'\033[1m'
  CLR_RESET=$'\033[0m'
else
  CLR_GREEN=""
  CLR_YELLOW=""
  CLR_RED=""
  CLR_CYAN=""
  CLR_BOLD=""
  CLR_RESET=""
fi

# Will be set by detect_os()
OS_ID=""
ARCH=""

# =============================================================================
# Utility functions
# =============================================================================

# print_banner — show a welcoming header so users know what is running.
# The ASCII art is output via a heredoc to avoid escaping issues with the
# single-quote and backtick characters present in the figlet-rendered text.
print_banner() {
  echo ""
  printf "${CLR_CYAN}${CLR_BOLD}"
  cat << 'BANNER_EOF'
  ___                   __  __            _ _     _  ___  ____
 / _ \ _ __   ___ _ __ |  \/  | __ _ ___ (_|_) __| |/ _ \/ ___|
| | | | '_ \ / _ \ '_ \| |\/| |/ _` / __|| | |/ _` | | | \___ \
| |_| | |_) |  __/ | | | |  | | (_| \__ \| | | (_| | |_| |___) |
 \___/| .__/ \___|_| |_|_|  |_|\__,_|___// |_|\__,_|\___/|____/
      |_|                              |__/
BANNER_EOF
  printf "${CLR_RESET}"
  echo ""
  print_mosque
  echo ""
  printf "${CLR_GREEN}${CLR_BOLD}        Free, open-source software for your masjid${CLR_RESET}\n"
  printf "${CLR_GREEN}     Prayer times, donations, displays & more — on your own server${CLR_RESET}\n"
  echo ""
}

# info — print a green informational message
info() {
  echo -e "${CLR_GREEN}[✓]${CLR_RESET} $*"
}

# warn — print a yellow warning (non-fatal)
warn() {
  echo -e "${CLR_YELLOW}[!]${CLR_RESET} $*"
}

# error — print a red error message and exit
error() {
  echo -e "${CLR_RED}[✗] Error:${CLR_RESET} $*" >&2
  exit 1
}

# has_tty — true when there is a terminal to ask questions on. `[ -r /dev/tty ]` is not
# enough: the device exists even with no terminal at all (automation, cron), and only
# OPENING it fails ("No such device or address"). `true`, not `:`, so a failed open can
# never end the script, even when bash runs in POSIX mode.
has_tty() {
  { true </dev/tty; } 2>/dev/null
}

# print_mosque — a little decorative masjid, shown in the banner and success box.
print_mosque() {
  printf "${CLR_CYAN}"
  cat << 'MOSQUE'
                        .
                       /|\
                      ( | )
                    __'-|-'__
                .-''    |    ''-.
              .'      .-'-.      '.
       __    /       /     \       \    __
      |  |  |       |  .-.  |       |  |  |
      |  |  |       | |   | |       |  |  |
      |  |  |       | |   | |       |  |  |
      |__|__|_______|_|___|_|_______|__|__|
MOSQUE
  printf "${CLR_RESET}"
}

# step — friendly, numbered progress header (set STEP_TOTAL before using).
STEP_TOTAL=6
STEP_NUM=0
step() {
  STEP_NUM=$((STEP_NUM + 1))
  echo ""
  printf "${CLR_CYAN}${CLR_BOLD}  ◆  Step %s of %s${CLR_RESET}  %s\n" "${STEP_NUM}" "${STEP_TOTAL}" "$*"
  printf "${CLR_CYAN}  ──────────────────────────────────────────────${CLR_RESET}\n"
}

# =============================================================================
# Step 1: Check we have the privileges we need
# =============================================================================

check_root() {
  if [ "$(id -u)" -ne 0 ]; then
    echo ""
    echo -e "${CLR_RED}This installer needs to run as root.${CLR_RESET}"
    echo ""
    echo "  Please re-run with sudo:"
    echo ""
    echo "    sudo bash install.sh"
    echo ""
    echo "  Or in one line (works with curl or wget):"
    echo ""
    echo '    sudo bash -c "$(curl -fsSL https://raw.githubusercontent.com/OpenMasjid-Solutions/OpenMasjidOS/master/install.sh || wget -qO- https://raw.githubusercontent.com/OpenMasjid-Solutions/OpenMasjidOS/master/install.sh)"'
    echo ""
    exit 1
  fi
  info "Running as root — good."
}

# =============================================================================
# Step 2: Detect operating system and CPU architecture
# =============================================================================

detect_os() {
  info "Detecting your system..."

  # --- Architecture ---
  local raw_arch
  raw_arch="$(uname -m)"

  case "$raw_arch" in
    x86_64)
      ARCH="amd64"
      ;;
    aarch64 | arm64)
      ARCH="arm64"
      ;;
  esac

  # A 64-bit kernel can run a 32-bit system on top (older Raspberry Pi OS images do), and
  # Docker there wants 32-bit images — which we don't publish, so the download would fail
  # only after Docker had been installed. Ask the package manager, not just the kernel.
  if [ "$ARCH" = "arm64" ] && command -v dpkg &>/dev/null \
    && [ "$(dpkg --print-architecture 2>/dev/null)" = "armhf" ]; then
    ARCH=""
    raw_arch="armhf"
  fi

  if [ -z "$ARCH" ]; then
    echo ""
    echo -e "${CLR_RED}Sorry, your CPU architecture ($raw_arch) is not supported yet.${CLR_RESET}"
    echo ""
    echo "  OpenMasjidOS currently supports:"
    echo "    • amd64  (standard desktop/server PCs)"
    echo "    • arm64  (Raspberry Pi 4/5, Apple Silicon servers)"
    echo ""
    case "$raw_arch" in
      arm*)
        echo "  This is a 32-bit system. On a Raspberry Pi 3, 4 or 5, install the 64-bit"
        echo "  Raspberry Pi OS (or Ubuntu Server 64-bit) and run this again."
        echo ""
        ;;
    esac
    echo "  If you would like support for your architecture, please open an issue at:"
    echo "  https://github.com/OpenMasjid-Solutions/OpenMasjidOS/issues"
    echo ""
    exit 1
  fi

  # --- Operating System ---
  # We read /etc/os-release which is the standard on all modern Linux distros
  if [ ! -f /etc/os-release ]; then
    error "Could not find /etc/os-release. Is this a supported Linux distribution?"
  fi

  # Source it in a subshell-safe way to get ID and ID_LIKE
  local os_id_raw=""
  local os_id_like=""
  os_id_raw="$(. /etc/os-release && echo "${ID:-}")"
  os_id_like="$(. /etc/os-release && echo "${ID_LIKE:-}")"

  case "$os_id_raw" in
    ubuntu)
      OS_ID="ubuntu"
      ;;
    debian)
      OS_ID="debian"
      ;;
    raspbian)
      # Raspberry Pi OS (formerly Raspbian) identifies as raspbian
      OS_ID="raspbian"
      ;;
    fedora)
      OS_ID="fedora"
      ;;
    rhel | centos | rocky | almalinux)
      # RHEL-family — dnf like Fedora, but NOT Fedora's Docker repository: that one is
      # keyed on Fedora's release numbers, so an EL "9" fetches a Fedora 9 that isn't there.
      OS_ID="rhel"
      ;;
    *)
      # Fall back to ID_LIKE — e.g. Linux Mint says ID_LIKE="ubuntu". EL rebuilds also list
      # "fedora", so they are matched first.
      case "$os_id_like" in
        *ubuntu* | *debian*)
          OS_ID="debian"
          ;;
        *rhel* | *centos*)
          OS_ID="rhel"
          ;;
        *fedora*)
          OS_ID="fedora"
          ;;
        *)
          echo ""
          echo -e "${CLR_RED}Sorry, your Linux distribution ($os_id_raw) is not supported yet.${CLR_RESET}"
          echo ""
          echo "  OpenMasjidOS currently supports:"
          echo "    • Ubuntu 20.04 / 22.04 / 24.04"
          echo "    • Debian 11 / 12"
          echo "    • Raspberry Pi OS 64-bit (Bookworm / Bullseye)"
          echo "    • Fedora (a release that is still supported)"
          echo "    • Rocky Linux / AlmaLinux / RHEL 8+"
          echo ""
          echo "  If you would like support for your distribution, please open an issue at:"
          echo "  https://github.com/OpenMasjid-Solutions/OpenMasjidOS/issues"
          echo ""
          exit 1
          ;;
      esac
      ;;
  esac

  info "Detected OS: ${os_id_raw} (${ARCH})"
}

# =============================================================================
# Step 3: Install curl (if missing), then Docker
# =============================================================================

# ensure_curl — many minimal systems (a fresh Debian, most LXC templates) ship
# WITHOUT curl. We use it for the Docker convenience script and the health check,
# and the admin will want it afterward — so install it up front via whichever
# package manager this system has. Safe to call when curl is already present.
ensure_curl() {
  if command -v curl &>/dev/null; then
    return 0
  fi
  warn "curl is not installed — installing it now..."
  if command -v apt-get &>/dev/null; then
    apt-get update -y && apt-get install -y curl
  elif command -v dnf &>/dev/null; then
    dnf -y install curl
  elif command -v yum &>/dev/null; then
    yum -y install curl
  elif command -v apk &>/dev/null; then
    apk add --no-cache curl
  fi
  if command -v curl &>/dev/null; then
    info "curl installed."
  else
    warn "Could not install curl automatically — falling back to wget where possible."
  fi
}

install_docker() {
  # Make sure curl exists before anything that relies on it.
  ensure_curl

  info "Checking for Docker..."

  # Installed but stopped is not "missing": start it rather than reinstalling over it.
  if command -v docker &>/dev/null && ! docker info &>/dev/null && command -v systemctl &>/dev/null; then
    systemctl start docker &>/dev/null || true
  fi

  # Check if the docker CLI exists and the daemon is reachable
  if command -v docker &>/dev/null && docker info &>/dev/null; then
    info "Docker is already installed — skipping installation."
  else
    # Update and Repair arrive here without having looked at the system yet.
    [ -n "$OS_ID" ] || detect_os
    warn "Docker isn't installed (or isn't working). Installing Docker now (this may take a minute)..."
    echo ""

    case "$OS_ID" in
      ubuntu | debian | raspbian | fedora)
        # Use Docker's official convenience script — it is the recommended path
        # for non-interactive installs and handles all the repository setup, including
        # Fedora 41+'s dnf5, whose "add a repository" command is spelled differently.
        # Users can inspect it at https://get.docker.com
        if command -v curl &>/dev/null; then
          curl -fsSL https://get.docker.com | sh
        elif command -v wget &>/dev/null; then
          wget -qO- https://get.docker.com | sh
        else
          error "Neither curl nor wget is available. Please install one and re-run."
        fi
        ;;
      rhel)
        # Rocky / Alma / RHEL / CentOS: Docker's RHEL repository, which follows EL release
        # numbers. These still ship dnf 4, so --add-repo is the right spelling here.
        dnf -y install dnf-plugins-core
        dnf config-manager --add-repo https://download.docker.com/linux/rhel/docker-ce.repo
        dnf -y install docker-ce docker-ce-cli containerd.io docker-compose-plugin
        ;;
    esac

    command -v docker &>/dev/null \
      || error "Docker could not be installed automatically. Please install it (https://docs.docker.com/engine/install/) and run this again."
    info "Docker installed successfully."
  fi

  # --- Ensure the docker compose plugin is present ---
  # 'docker compose' (v2 plugin) is different from the older 'docker-compose' binary.
  # We require the v2 plugin.
  if ! docker compose version &>/dev/null; then
    warn "The 'docker compose' plugin is not available. Installing it..."
    [ -n "$OS_ID" ] || detect_os

    # docker-compose-plugin exists only in Docker's own repository. A distro's Docker
    # (docker.io, moby-engine) pairs with its own package instead, so try that next.
    case "$OS_ID" in
      ubuntu | debian | raspbian)
        apt-get update -y || true
        apt-get install -y docker-compose-plugin || apt-get install -y docker-compose-v2 || true
        ;;
      fedora | rhel)
        dnf -y install docker-compose-plugin || dnf -y install docker-compose || true
        ;;
    esac

    docker compose version &>/dev/null \
      || error "The 'docker compose' plugin could not be installed automatically. Please install it (https://docs.docker.com/compose/install/linux/) and run this again."
  fi

  info "Docker Compose plugin is available."

  # --- Start and enable the Docker service ---
  if command -v systemctl &>/dev/null; then
    systemctl enable docker --now
    info "Docker service is enabled and running."
  fi

  # --- Add the invoking user to the docker group so they can use Docker
  #     without sudo in future sessions (won't affect root) ---
  local invoking_user="${SUDO_USER:-}"
  if [ -n "$invoking_user" ] && [ "$invoking_user" != "root" ]; then
    if ! groups "$invoking_user" | grep -q '\bdocker\b'; then
      usermod -aG docker "$invoking_user"
      warn "Added '$invoking_user' to the docker group."
      warn "You may need to log out and back in for this to take effect for manual docker commands."
    fi
  fi
}

# =============================================================================
# Step 4: Create the data directory structure
# =============================================================================

setup_data_dir() {
  info "Setting up data directory at ${DATA_DIR}..."

  # Create all subdirectories we need.
  # -p means: create parent dirs as needed and don't fail if they already exist.
  # (Apps' own data — their databases — lives in Docker named volumes, not in here.)
  mkdir -p "${DATA_DIR}/config"
  mkdir -p "${DATA_DIR}/apps"

  # Restrict permissions — only root should read these. config/ holds the admin
  # credential store; apps/ holds each app's .env (which carries its Fabric
  # secret). 750 keeps non-root local users out.
  chmod 750 "${DATA_DIR}"
  chmod 750 "${DATA_DIR}/config"
  chmod 750 "${DATA_DIR}/apps"

  info "Data directory ready."
}

# seed_channel — tell a NEW install that it is on the Development channel. The platform
# reads its channel from config/settings.json and treats a missing one as Stable, so a
# fresh --channel=dev box ran a Development build while serving the Stable catalogue and
# offering a "downgrade" to Stable. A settings file that already exists is never touched.
seed_channel() {
  local settings="${DATA_DIR}/config/settings.json"
  if [ "${CHANNEL:-}" = "dev" ] && [ ! -e "${settings}" ]; then
    # 0600, root-owned, like every file the core keeps in config/.
    ( umask 077 && printf '{\n  "updateChannel": "dev"\n}\n' > "${settings}" )
    info "This machine is set up on the Development channel."
  fi
}

# =============================================================================
# Step 5: Write (or refresh) the core docker-compose.yml
# =============================================================================

# current_core_ref — the core image reference this machine is already using, or empty.
#
# The compose file is the honest record of what the box runs: the DASHBOARD's updater
# writes this same line (`alignComposeImage` in docker/update.ts), so it reflects a
# channel switch made from Settings. Anchored to our repo name so an app's image, a
# comment or a volume path can never be picked up.
#
# A missing or damaged compose file (is_installed accepts config/ alone) must not read as
# "no reference" — Update and Repair would then put a Development box on Stable. The core
# container, while it exists, still names the image it was started from.
current_core_ref() {
  local ref=""
  if [ -f "${DATA_DIR}/docker-compose.yml" ]; then
    ref="$(sed -n 's|^[[:space:]]*image:[[:space:]]*\([^[:space:]]*openmasjid-core[^[:space:]]*\)[[:space:]]*$|\1|p' \
      "${DATA_DIR}/docker-compose.yml" | head -n 1)"
  fi
  if [ -z "${ref}" ] && command -v docker &>/dev/null; then
    ref="$(docker inspect --type container -f '{{.Config.Image}}' openmasjid-core 2>/dev/null || true)"
    case "${ref}" in
      *openmasjid-core*) ;;
      *) ref="" ;;
    esac
  fi
  echo "${ref}"
}

# image_repo — an image reference without its tag or digest, keeping any registry port:
# a ':' starts a tag only after the last '/' (my-mirror:5000/openmasjid-core:dev). The same
# rule as `retarget` in docker/update.ts.
image_repo() {
  local ref="${1%%@*}"
  case "${ref##*/}" in
    *:*) ref="${ref%:*}" ;;
  esac
  echo "${ref}"
}

# current_channel — dev or main, read from the tag the box is on.
# A Development build's tag is either the moving `:dev` alias or a semver PRERELEASE
# (`0.50.4-dev.5`), which is how the whole Development channel is versioned.
current_channel() {
  case "$(current_core_ref)" in
    *:dev|*-dev.*|*-dev) echo "dev" ;;
    *)                   echo "main" ;;
  esac
}

# resolve_image — decide which image reference this run should write.
#
# THE RULE THAT WAS MISSING: a masjid's channel is theirs, and the installer must never
# move them off it by accident. Update and Repair both rewrite the compose file, and both
# wrote `:latest` unconditionally — so a box on the Development channel that ran the
# one-liner to repair a broken update was silently put back on Stable, while the dashboard
# still said Development. Repairing a broken dev box was therefore impossible from the
# installer: the repair itself changed the channel.
#
# Modes differ, because the two actions mean different things:
#   keep    (Repair)          — the exact reference already there. Repair means "make this
#                               work again", never "move it to another version".
#   channel (Update/Install)  — the newest build on the channel this box is already on.
#                               Keeping the exact pinned version here would make Update a
#                               no-op, since the dashboard pins the exact version it
#                               installed.
#
# A digest pin is preserved in BOTH modes, exactly as the dashboard's updater does — an
# operator who pinned it meant it, and quietly unpinning it would be the worst of the
# three outcomes.
#
# Only the TAG ever changes: the registry this machine already pulls from (a private
# mirror, say) is kept, again exactly as the dashboard's updater does.
resolve_image() {
  local mode="${1:-channel}"
  local existing repo
  existing="$(current_core_ref)"
  repo="${CORE_REPO}"
  if [ -n "${existing}" ]; then
    repo="$(image_repo "${existing}")"
  fi

  # An explicit --channel always wins: that is the operator saying so, on this run.
  if [ -n "${CHANNEL:-}" ]; then
    case "${CHANNEL}" in
      dev)  IMAGE="${repo}:dev" ;;
      *)    IMAGE="${repo}:latest" ;;
    esac
    return 0
  fi

  [ -n "${existing}" ] || return 0

  case "${existing}" in
    *@sha256:*)
      IMAGE="${existing}"
      info "Keeping the pinned core image this machine already uses."
      return 0
      ;;
  esac

  if [ "${mode}" = "keep" ]; then
    IMAGE="${existing}"
    return 0
  fi

  if [ "$(current_channel)" = "dev" ]; then
    IMAGE="${repo}:dev"
    info "This machine is on the Development channel — updating to the latest Development build."
  else
    IMAGE="${repo}:latest"
  fi
}

# write_compose_file — write the core's compose file naming ${IMAGE}. Callers decide the
# image first (resolve_image), because WHEN it is written matters: Update downloads before
# it writes (see do_update).
write_compose_file() {
  info "Writing core service configuration..."

  # We always overwrite this file so re-running the installer picks up any
  # changes to the image tag or configuration defaults.
  cat > "${DATA_DIR}/docker-compose.yml" << EOF
# OpenMasjidOS — core service
# Generated by install.sh — safe to re-run. Settings live in ./config and app files in
# ./apps; each app's own data (its databases) is in Docker named volumes, not in this
# folder — so to move to another machine, use a backup (Settings → Advanced).
# Do not edit this file by hand unless you know what you are doing; the installer
# will overwrite it on the next run.

services:
  core:
    image: ${IMAGE}
    container_name: openmasjid-core
    restart: unless-stopped

    ports:
      # ${PORT} = HTTP front door (health, Fabric API, and a redirect to HTTPS).
      # ${TLS_PORT} = the dashboard itself, over HTTPS (self-signed by default).
      - "${PORT}:${PORT}"
      - "${TLS_PORT}:${TLS_PORT}"
      # Per-app HTTPS proxies for apps that need a secure context (Stripe apps).
      - "${APP_TLS_MIN}-${APP_TLS_MAX}:${APP_TLS_MIN}-${APP_TLS_MAX}"

    # Lets the per-app TLS proxy reach an app's published port back on the host.
    extra_hosts:
      - "host.docker.internal:host-gateway"

    volumes:
      # Mount the Docker socket so the core can manage app containers on this host.
      # This is intentional and required; the core never passes this socket to apps
      # unless an app's manifest explicitly requests it and the admin approves.
      - /var/run/docker.sock:/var/run/docker.sock

      # Mount our data directory so config and app state persist across core
      # container restarts and upgrades. (Apps' own data is in Docker volumes.)
      - ${DATA_DIR}:/data

      # Mount the host's /proc read-only so system stats (esp. memory) reflect
      # the MACHINE (or LXC, via lxcfs) rather than the bare host underneath.
      - /proc:/host/proc:ro

      # Mount the host cgroup read-only so memory usage matches what Proxmox/the
      # host reports (memory.current minus reclaimable cache) — lxcfs meminfo can
      # disagree significantly inside an LXC.
      - /sys/fs/cgroup:/host/sys/fs/cgroup:ro

    environment:
      # Tell the core where its data lives inside the container
      OPENMASJID_DATA_DIR: /data
      # The HTTP front-door port, and the HTTPS port the dashboard is served on.
      OPENMASJID_PORT: "${PORT}"
      OPENMASJID_TLS_PORT: "${TLS_PORT}"
      # Per-app HTTPS proxy port range (must match the published range above).
      OPENMASJID_APP_TLS_MIN: "${APP_TLS_MIN}"
      OPENMASJID_APP_TLS_MAX: "${APP_TLS_MAX}"
      # Point the stats collector at the mounted host /proc + cgroup.
      HOST_PROC: /host/proc
      HOST_CGROUP: /host/sys/fs/cgroup
      # This machine's LAN address, so installed apps can be told where to reach
      # the dashboard. The core CANNOT work this out for itself: it runs on a
      # bridge network, so its own interfaces are the container's 172.x, not the
      # host's. Rewritten on every install / update / repair, which is what makes
      # a subnet move self-healing. Left empty if we couldn't determine one --
      # the core then falls back to the address admins actually reach it on.
      OPENMASJID_HOST_IP: "$(get_host_ip_for_apps)"
      NODE_ENV: production

    healthcheck:
      # The Alpine runtime ships busybox wget — a tiny HTTP check.
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:${PORT}/api/health"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 20s

    labels:
      # Label the core itself so it is easy to identify
      com.openmasjid.service: "core"
EOF

  info "Configuration written to ${DATA_DIR}/docker-compose.yml"
}

# =============================================================================
# Step 6: Pull the image and start the service
# =============================================================================

pull_and_start() {
  info "Downloading OpenMasjidOS — a one-time download that can take a minute or two on slower internet. Please wait..."

  # Pull explicitly first so progress is visible and errors are clear
  docker pull "${IMAGE}"

  info "Starting OpenMasjidOS up..."

  # -p sets the Compose project name so it is consistent regardless of the
  # directory name. --detach runs it in the background.
  docker compose \
    --project-name "${COMPOSE_PROJECT}" \
    --file "${DATA_DIR}/docker-compose.yml" \
    up --detach

  info "Service started."
}

# =============================================================================
# Step 7: Wait for the service to become healthy
# =============================================================================

wait_for_health() {
  info "Waiting for OpenMasjidOS to finish starting up..."

  local max_seconds=60
  local elapsed=0
  local health_url="http://localhost:${PORT}/api/health"

  printf "  "

  while [ "$elapsed" -lt "$max_seconds" ]; do
    # Try to reach the health endpoint; suppress all output from curl/wget
    if command -v curl &>/dev/null; then
      if curl -sf --max-time 3 "$health_url" &>/dev/null; then
        echo ""
        info "OpenMasjidOS is up and healthy!"
        return 0
      fi
    elif command -v wget &>/dev/null; then
      if wget -q --timeout=3 -O /dev/null "$health_url" &>/dev/null; then
        echo ""
        info "OpenMasjidOS is up and healthy!"
        return 0
      fi
    fi

    printf "."
    sleep 2
    elapsed=$((elapsed + 2))
  done

  echo ""
  echo ""
  echo -e "${CLR_YELLOW}OpenMasjidOS is taking longer than expected to start.${CLR_RESET}"
  echo ""
  echo "  This can happen on slower hardware (like a Raspberry Pi) or a slow internet connection."
  echo "  The service may still come up on its own. You can check its status with:"
  echo ""
  echo "    docker logs openmasjid-core"
  echo ""
  echo "  And try opening the dashboard at: https://$(get_server_ip)$( [ "${TLS_PORT}" != "443" ] && echo ":${TLS_PORT}" )"
  echo ""
  # Nothing is torn down just because startup was slow — but the callers must not then
  # announce that it is ready, and automation must be able to tell.
  return 1
}

# =============================================================================
# Helper: get the server's primary LAN IP address
# =============================================================================

get_server_ip() {
  local ip=""

  # Try hostname -I first (Linux standard, returns all IPs space-separated)
  if command -v hostname &>/dev/null; then
    ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  fi

  # Fall back to ip route if we got nothing useful
  if [ -z "$ip" ] || [ "$ip" = "127.0.0.1" ]; then
    if command -v ip &>/dev/null; then
      # The address is the field after "src" — the line goes on (".. src 192.168.1.50 uid 0").
      ip="$(ip route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") {print $(i + 1); exit}}')"
    fi
  fi

  # If still nothing, show localhost
  if [ -z "$ip" ]; then
    ip="localhost"
  fi

  echo "$ip"
}

# The same address, but ONLY when it is a real routable IPv4 — emitted into the
# core's environment as OPENMASJID_HOST_IP so it can tell installed apps where to
# reach the dashboard. The core cannot discover this itself (it runs on a bridge
# network, so its own interfaces are the container's, not this machine's).
#
# Prints an EMPTY string rather than a placeholder: "localhost" and a link-local
# 169.254.x address are both useless from inside an app container, and the core
# treats empty as "fall back to the address admins actually reach me on".
get_host_ip_for_apps() {
  local ip
  ip="$(get_server_ip)"
  case "$ip" in
    localhost|127.*|169.254.*|"") echo "" ;;
    *.*.*.*) echo "$ip" ;;
    *) echo "" ;;
  esac
}

# =============================================================================
# Acknowledgements — credit the people and organisations behind the project.
# Shown at the end of every install / update / repair, right before we print
# the dashboard address. Keep in step with the README "Acknowledgements".
# =============================================================================

print_acknowledgements() {
  echo ""
  printf "${CLR_CYAN}${CLR_BOLD}  ┌─ With gratitude ──────────────────────────────${CLR_RESET}\n"
  printf "${CLR_CYAN}  │${CLR_RESET}\n"
  printf "${CLR_CYAN}  │${CLR_RESET}   OpenMasjidOS is built with the help of:\n"
  printf "${CLR_CYAN}  │${CLR_RESET}\n"
  printf "${CLR_CYAN}  │${CLR_RESET}     Created by  ${CLR_BOLD}Hasan Ismail${CLR_RESET}\n"
  printf "${CLR_CYAN}  │${CLR_RESET}     With help   ${CLR_BOLD}Qari Ijaz${CLR_RESET} & ${CLR_BOLD}Osman Sayed${CLR_RESET}\n"
  printf "${CLR_CYAN}  │${CLR_RESET}\n"
  printf "${CLR_CYAN}  │${CLR_RESET}   Generously sponsored by:\n"
  printf "${CLR_CYAN}  │${CLR_RESET}     ${CLR_BOLD}An-Noor Institute${CLR_RESET}\n"
  printf "${CLR_CYAN}  │${CLR_RESET}     ${CLR_BOLD}Rihlatul Ilm Foundation${CLR_RESET}\n"
  printf "${CLR_CYAN}  │${CLR_RESET}     ${CLR_BOLD}AsmaTec Inc.${CLR_RESET}\n"
  printf "${CLR_CYAN}  │${CLR_RESET}\n"
  printf "${CLR_CYAN}  │${CLR_RESET}   ${CLR_GREEN}May Allah reward everyone who made it possible.${CLR_RESET}\n"
  printf "${CLR_CYAN}${CLR_BOLD}  └───────────────────────────────────────────────${CLR_RESET}\n"
  echo ""
}

# =============================================================================
# Step 8: Print the success message
# =============================================================================

print_success() {
  local server_ip dashboard_url inner border n pad spaces
  server_ip="$(get_server_ip)"
  dashboard_url="https://${server_ip}"
  [ "${TLS_PORT}" != "443" ] && dashboard_url="${dashboard_url}:${TLS_PORT}"

  # Box drawn programmatically so the borders always line up regardless of how
  # long any line is. `inner` is the text width between "║ " and " ║"; it must be
  # >= the longest line below (the repo URL, 52 chars). Build the horizontal rule
  # to match with a POSIX loop (no seq/printf-* dependency, so busybox is fine).
  inner=56
  border=""; n=$(( inner + 2 ))
  while [ "$n" -gt 0 ]; do border="${border}═"; n=$(( n - 1 )); done

  # A content line: "║ " + text left-justified to `inner` + " ║".
  bx() { printf '  ║ %-56s ║\n' "$1"; }

  echo ""
  printf "${CLR_GREEN}${CLR_BOLD}"
  printf '  ╔%s╗\n' "$border"
  bx ""
  bx "[=]  OpenMasjidOS is ready!"
  bx ""
  bx "Open your browser and go to:"
  bx ""
  # URL line is coloured cyan; ANSI codes have zero visible width, so pad by hand
  # rather than with %-*s (which would count the escape bytes).
  pad=$(( inner - ${#dashboard_url} )); [ "$pad" -lt 0 ] && pad=0
  spaces=""; n="$pad"; while [ "$n" -gt 0 ]; do spaces="${spaces} "; n=$(( n - 1 )); done
  printf "  ║ ${CLR_CYAN}%s${CLR_GREEN}${CLR_BOLD}%s ║\n" "${dashboard_url}" "${spaces}"
  bx ""
  printf '  ╠%s╣\n' "$border"
  bx ""
  bx "First time?"
  bx "The setup wizard will guide you through creating"
  bx "your admin account to sign in."
  bx ""
  printf '  ╠%s╣\n' "$border"
  bx ""
  bx "Need help or want to report an issue?"
  bx "https://github.com/OpenMasjid-Solutions/OpenMasjidOS"
  bx ""
  printf '  ╚%s╝\n' "$border"
  printf "${CLR_RESET}\n"
  echo ""
  printf "  Your settings are kept in ${CLR_BOLD}%s${CLR_RESET} and your apps' data in Docker\n" "${DATA_DIR}"
  printf "  volumes; both survive upgrades. To move to another machine, use a backup\n"
  printf "  (Settings -> Advanced) — copying that folder alone leaves your apps' data behind.\n"
  printf "  To update OpenMasjidOS in the future, simply re-run this installer.\n"
  echo ""
  printf "  ${CLR_BOLD}A note about the lock icon:${CLR_RESET} the dashboard uses a self-signed\n"
  printf "  certificate, so the first time each device opens it the browser shows a\n"
  printf "  \"Not secure\" warning. That's expected — click ${CLR_BOLD}Advanced -> Proceed${CLR_RESET} once.\n"
  printf "  (You can upload your own certificate later in Settings -> Advanced.)\n"
  echo ""
}

# =============================================================================
# Lifecycle: detect state, show a menu, and run the chosen action
# =============================================================================

# is_installed — true if OpenMasjidOS is already on this machine.
#
# Deliberately generous: offering a FRESH INSTALL to a masjid that already has one is the
# worst answer this script can give, because it reads as "your server is empty" to someone
# whose apps and data are sitting right there. So any one of these is enough — a missing
# or damaged compose file (the most likely casualty of a half-finished update) must not
# make a working install look absent.
is_installed() {
  [ -f "${DATA_DIR}/docker-compose.yml" ] && return 0
  # The masjid's own data. If this exists, they are installed, whatever state the rest is in.
  [ -d "${DATA_DIR}/config" ] && return 0
  [ -d "${DATA_DIR}/apps" ] && return 0
  if command -v docker &>/dev/null; then
    # -a, so a stopped or exited core still counts.
    docker ps -a --format '{{.Names}}' 2>/dev/null | grep -q '^openmasjid-core$' && return 0
  fi
  return 1
}

# menu_fresh / menu_existing — print a menu to the terminal and echo the chosen
# action to stdout. IMPORTANT: we read from /dev/tty, not stdin — under
# `curl ... | bash` stdin IS the script, so a plain `read` never reaches the
# keyboard. /dev/tty is the actual controlling terminal. With no terminal
# (CI/automation) we fall back to a safe default.
menu_fresh() {
  if ! has_tty; then echo "install"; return; fi
  {
    echo ""
    printf "${CLR_CYAN}${CLR_BOLD}  ┌─ Welcome! Let's get you set up ───────────────${CLR_RESET}\n"
    printf "${CLR_CYAN}  │${CLR_RESET}\n"
    printf "${CLR_CYAN}  │${CLR_RESET}   ${CLR_GREEN}${CLR_BOLD}1)${CLR_RESET} Install  ${CLR_BOLD}—${CLR_RESET} set up OpenMasjidOS now\n"
    printf "${CLR_CYAN}  │${CLR_RESET}   ${CLR_GREEN}${CLR_BOLD}2)${CLR_RESET} Exit     ${CLR_BOLD}—${CLR_RESET} do nothing\n"
    printf "${CLR_CYAN}  │${CLR_RESET}\n"
    printf "${CLR_CYAN}${CLR_BOLD}  └───────────────────────────────────────────────${CLR_RESET}\n"
    printf "  Type a number and press Enter ${CLR_BOLD}[1]${CLR_RESET}: "
  } > /dev/tty
  local r=""; read -r r < /dev/tty || r=""
  case "$r" in
    2) echo "exit" ;;
    *) echo "install" ;;
  esac
}

menu_existing() {
  if ! has_tty; then echo "update"; return; fi
  {
    echo ""
    printf "${CLR_CYAN}${CLR_BOLD}  ┌─ OpenMasjidOS is already installed ───────────${CLR_RESET}\n"
    printf "${CLR_CYAN}  │${CLR_RESET}   What would you like to do?\n"
    printf "${CLR_CYAN}  │${CLR_RESET}\n"
    printf "${CLR_CYAN}  │${CLR_RESET}   ${CLR_GREEN}${CLR_BOLD}1)${CLR_RESET} Update       ${CLR_BOLD}—${CLR_RESET} get the latest version (keeps your apps & data)\n"
    printf "${CLR_CYAN}  │${CLR_RESET}   ${CLR_GREEN}${CLR_BOLD}2)${CLR_RESET} Repair       ${CLR_BOLD}—${CLR_RESET} fix a broken install and restart\n"
    printf "${CLR_CYAN}  │${CLR_RESET}   ${CLR_GREEN}${CLR_BOLD}3)${CLR_RESET} Reset sign-in ${CLR_BOLD}—${CLR_RESET} new password + re-link apps (keeps all data)\n"
    printf "${CLR_CYAN}  │${CLR_RESET}   ${CLR_GREEN}${CLR_BOLD}4)${CLR_RESET} Remove       ${CLR_BOLD}—${CLR_RESET} uninstall (your apps & data stay safe)\n"
    printf "${CLR_CYAN}  │${CLR_RESET}   ${CLR_GREEN}${CLR_BOLD}5)${CLR_RESET} Quit         ${CLR_BOLD}—${CLR_RESET} do nothing\n"
    printf "${CLR_CYAN}  │${CLR_RESET}\n"
    printf "${CLR_CYAN}${CLR_BOLD}  └───────────────────────────────────────────────${CLR_RESET}\n"
    printf "  Type a number and press Enter ${CLR_BOLD}[1]${CLR_RESET}: "
  } > /dev/tty
  local r=""; read -r r < /dev/tty || r=""
  case "$r" in
    2) echo "repair" ;;
    3) echo "reset-signin" ;;
    4) echo "uninstall" ;;
    5) echo "quit" ;;
    *) echo "update" ;;
  esac
}

# do_reset_signin — full sign-in recovery (e.g. after restoring onto a new
# machine): set a new admin password, drop all sessions, and rotate every app's
# Fabric key. Runs the interactive CLI inside the core container. KEEPS all data.
do_reset_signin() {
  check_root
  echo ""
  info "Resetting the sign-in layer (your apps and their data are kept)."
  if ! docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^openmasjid-core$'; then
    warn "OpenMasjidOS isn't running. Starting it first…"
    do_repair
  fi
  # The reset asks questions, so it reads the TERMINAL: under `curl … | sudo bash` stdin is
  # the pipe the script arrived on, already at its end, and the reset would read nothing and
  # quietly change nothing. -t gives the prompts a real terminal. With no terminal at all
  # (automation), the answers come from stdin.
  if has_tty; then
    docker exec -it openmasjid-core node packages/core/dist/reset-auth.js < /dev/tty
  else
    docker exec -i openmasjid-core node packages/core/dist/reset-auth.js
  fi
}

# do_install — first-time guided install.
do_install() {
  echo ""
  echo "  Setting up OpenMasjidOS on this machine. This takes a minute or two —"
  echo "  grab a cup of tea and we'll let you know when it's ready. ☕"

  step "Checking your computer"
  check_root
  detect_os

  step "Making sure Docker is installed (the engine that runs the apps)"
  install_docker

  step "Creating a safe place for your data"
  setup_data_dir
  seed_channel

  step "Writing the configuration"
  resolve_image channel
  write_compose_file

  step "Downloading OpenMasjidOS and starting it up"
  pull_and_start

  step "Waiting for everything to be ready"
  wait_for_health || exit 1

  # Thank the people and sponsors who made this possible, then show the URL.
  print_acknowledgements
  print_success
}

# do_update — pull the latest core and recreate it. NEVER touches installed
# apps (separate compose projects) or their data — see CLAUDE.md golden rule.
do_update() {
  check_root
  install_docker          # idempotent: present → skip
  setup_data_dir          # mkdir -p only
  # Download BEFORE writing the new image into the compose file. A failed download stops
  # the script here (set -e), and a compose file already naming the new image would then
  # be what the next restart of the core reads — coming back on a build it never ran.
  resolve_image channel
  info "Updating to the latest version..."
  docker pull "${IMAGE}"
  write_compose_file
  docker compose --project-name "${COMPOSE_PROJECT}" --file "${DATA_DIR}/docker-compose.yml" up --detach
  wait_for_health || exit 1
  echo ""
  info "OpenMasjidOS is up to date. Your installed apps and data were left untouched."
  print_acknowledgements
  # The dashboard is HTTPS. Port 80 only redirects there, and only on the masjid's network.
  echo "  Open it at: https://$(get_server_ip)$( [ "${TLS_PORT}" != "443" ] && echo ":${TLS_PORT}" )"
  echo ""
}

# do_repair — like update but force-recreates the core and re-fixes config.
# Also only touches the core project.
do_repair() {
  check_root
  install_docker
  setup_data_dir
  # Repair must not move the machine to a different version — only make what is already
  # there work again. This is the path a masjid reaches for when an update went wrong,
  # so changing the version underneath them is the last thing it should do.
  resolve_image keep
  write_compose_file
  info "Repairing — recreating the core service..."
  # Download only what this machine doesn't have. The reference is often a moving tag
  # (`:latest`, `:dev`), and pulling one again would move the machine to a newer build.
  docker image inspect "${IMAGE}" &>/dev/null || docker pull "${IMAGE}"
  docker compose --project-name "${COMPOSE_PROJECT}" --file "${DATA_DIR}/docker-compose.yml" up --detach --force-recreate
  wait_for_health || exit 1
  echo ""
  info "Repair complete. Your installed apps and data were left untouched."
  print_acknowledgements
  # The dashboard is HTTPS. Port 80 only redirects there, and only on the masjid's network.
  echo "  Open it at: https://$(get_server_ip)$( [ "${TLS_PORT}" != "443" ] && echo ":${TLS_PORT}" )"
  echo ""
}

# do_uninstall — remove the core. Installed apps keep running and their data is
# kept UNLESS the user explicitly types DELETE (golden rule).
do_uninstall() {
  check_root
  info "Stopping and removing the OpenMasjidOS core..."
  if [ -f "${DATA_DIR}/docker-compose.yml" ]; then
    docker compose --project-name "${COMPOSE_PROJECT}" --file "${DATA_DIR}/docker-compose.yml" down || true
  else
    docker rm -f openmasjid-core 2>/dev/null || true
  fi
  # The core runs the Cloudflare tunnel as a container of its own that restarts by itself,
  # so it would go on forwarding the public addresses to this machine — and after every
  # reboot. Its token stays in config/, and reinstalling turns it back on.
  if docker inspect --type container openmasjid-cloudflared &>/dev/null; then
    docker rm -f openmasjid-cloudflared &>/dev/null || true
    info "Remote access (the Cloudflare tunnel) is off until OpenMasjidOS is reinstalled."
  fi
  # The assistant's engines are containers of the core's too, usually stopped, on a network
  # only they and the core use. Its downloaded models are in ${DATA_DIR}/.assistant, which DELETE
  # below takes with everything else.
  docker rm -f openmasjid-ai-llm openmasjid-ai-whisper &>/dev/null || true
  docker network rm openmasjid-ai &>/dev/null || true
  echo ""
  info "The OpenMasjidOS core has been removed."
  echo "  Your installed apps are still running and all your data is kept: settings in"
  echo "  ${DATA_DIR}, and your apps' data in Docker volumes."
  echo "  (Re-run this installer any time to bring the dashboard back — it will find your apps.)"
  echo ""

  local confirm=""
  if has_tty; then
    printf "  Also remove ALL installed apps and their data? This cannot be undone.\n  Type %sDELETE%s to confirm, or press Enter to keep everything: " "${CLR_BOLD}" "${CLR_RESET}" > /dev/tty
    read -r confirm < /dev/tty || confirm=""
  fi

  if [ "$confirm" = "DELETE" ]; then
    warn "Removing all installed apps and their data..."
    # Only here — and only after explicit DELETE — do we stop user app projects.
    # Capture first (|| true) so an empty list can't trip `set -e` / pipefail.
    local projects=""
    projects="$(docker ps -a --format '{{.Label "com.docker.compose.project"}}' 2>/dev/null | grep '^omos-' | sort -u || true)"
    if [ -n "$projects" ]; then
      while read -r proj; do
        # Run from /tmp so a stray docker-compose.yml in the caller's CWD can't
        # hijack the teardown — `down` then operates purely by project label.
        [ -n "$proj" ] && ( cd /tmp && docker compose -p "$proj" down -v ) 2>/dev/null || true
      done <<< "$projects"
    fi
    # An app removed earlier with "keep its data" has volumes but no containers, so the
    # loop above never sees it. Remove every volume still belonging to an omos-* project.
    local volumes=""
    volumes="$(docker volume ls --format '{{.Name}} {{.Label "com.docker.compose.project"}}' 2>/dev/null \
      | awk '$2 ~ /^omos-/ {print $1}' || true)"
    if [ -n "$volumes" ]; then
      while read -r vol; do
        [ -n "$vol" ] && docker volume rm "$vol" &>/dev/null || true
      done <<< "$volumes"
    fi
    rm -rf "${DATA_DIR}"
    info "Everything has been removed."
  else
    info "Kept all your apps and data."
  fi

  # A grateful farewell — the same credits shown on install/update/repair.
  print_acknowledgements
  echo "  Thank you for running OpenMasjidOS. You're welcome back any time."
  echo ""
}

# =============================================================================
# main — detect state, branch, run
# =============================================================================

main() {
  print_banner

  # Optional non-interactive override: --install / --update / --repair / --uninstall.
  local action=""
  local want_channel=""
  for arg in "$@"; do
    case "$arg" in
      --install)            action="install" ;;
      --update)             action="update" ;;
      --repair)             action="repair" ;;
      --reset-signin)       action="reset-signin" ;;
      --uninstall|--remove) action="uninstall" ;;
      # Which channel to install/update from. Without this the machine keeps whatever
      # channel it is already on (see resolve_image) — the installer never moves a
      # masjid between channels on its own.
      --channel=*)          want_channel="${arg#--channel=}" ;;
      --dev)                want_channel="dev" ;;
      # Said out loud rather than skipped: a run that quietly ignores what it was told
      # (here, `--channel main` with a space) does something the operator didn't ask for.
      --channel)            error "Use --channel=main or --channel=dev." ;;
      --)                   ;;  # end of options, e.g. `bash install.sh -- --channel=dev`
      *)                    error "Unknown option: ${arg}" ;;
    esac
  done
  if [ -n "${want_channel}" ]; then
    case "${want_channel}" in
      dev|main) CHANNEL="${want_channel}" ;;
      # Anything else is a typo, and guessing which channel was meant is exactly the
      # mistake this whole function exists to prevent.
      *) error "Unknown channel '${want_channel}'. Use --channel=main or --channel=dev." ;;
    esac
  fi

  # No override → detect state and ask.
  if [ -z "$action" ]; then
    if is_installed; then
      action="$(menu_existing)"
    else
      action="$(menu_fresh)"
    fi
  fi

  case "$action" in
    install)      do_install ;;
    update)       do_update ;;
    repair)       do_repair ;;
    reset-signin) do_reset_signin ;;
    uninstall)    do_uninstall ;;
    exit|quit|"") echo "  No changes made."; exit 0 ;;
    *) error "Unknown action: ${action}" ;;
  esac
}

# Run!
main "$@"
