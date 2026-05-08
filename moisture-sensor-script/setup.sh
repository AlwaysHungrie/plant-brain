#!/usr/bin/env bash
# Setup script for moisture-sensor-script on Raspberry Pi OS 64-bit.
# Run as root or with sudo.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "=== moisture-sensor-script setup ==="

# ── System deps ───────────────────────────────────────────────────────────────

echo "[1/5] Installing system packages..."
apt-get update -q
apt-get install -y -q pigpio curl git

echo "[1/5] Enabling pigpio daemon at boot..."
systemctl enable pigpiod
systemctl start pigpiod

# Enable SPI kernel module
if ! grep -q "^dtparam=spi=on" /boot/config.txt; then
  echo "dtparam=spi=on" >> /boot/config.txt
  echo "  SPI enabled in /boot/config.txt — reboot required."
else
  echo "  SPI already enabled."
fi

# ── Node.js via nvm ───────────────────────────────────────────────────────────

echo "[2/5] Checking Node.js..."
if ! command -v node &>/dev/null; then
  echo "  Installing nvm + Node 20..."
  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash
  # shellcheck disable=SC1090
  source ~/.bashrc || true
  export NVM_DIR="$HOME/.nvm"
  # shellcheck disable=SC1090
  [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
  nvm install 20
  nvm use 20
  nvm alias default 20
else
  echo "  Node $(node --version) already installed."
fi

# ── npm deps ──────────────────────────────────────────────────────────────────

echo "[3/5] Installing npm dependencies..."
cd "$SCRIPT_DIR"
npm install
npm install pigpio       # GPIO + SPI on Pi

# ── .env setup ────────────────────────────────────────────────────────────────

echo "[4/5] Checking .env..."
if [ ! -f "$SCRIPT_DIR/.env" ]; then
  cp "$SCRIPT_DIR/.env.example" "$SCRIPT_DIR/.env"
  echo ""
  echo "  !! .env created from .env.example."
  echo "  !! Fill in WALLET_PRIVATE_KEY and HELIUS_API_KEY before running."
  echo "  !! Edit: nano $SCRIPT_DIR/.env"
  echo ""
else
  echo "  .env already exists, skipping."
fi

# ── Cron ──────────────────────────────────────────────────────────────────────

echo "[5/5] Installing cron job..."
set -a && . "$SCRIPT_DIR/.env" && set +a
npx tsx "$SCRIPT_DIR/index.ts" --install-cron

echo ""
echo "=== Setup complete ==="
echo ""
echo "Next steps:"
echo "  1. Edit .env:                    nano $SCRIPT_DIR/.env"
echo "  2. Calibrate ADC (optional):     npx tsx $SCRIPT_DIR/index.ts --calibrate"
echo "  3. Test one tick:                npx tsx $SCRIPT_DIR/index.ts --run"
echo "  4. Watch logs:                   tail -f /var/log/moisture-sensor.log"
echo ""
echo "If you enabled SPI for the first time, reboot now: sudo reboot"
