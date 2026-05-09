# Plant Brain

Scripts that run on local hardware — a Raspberry Pi 4 (4GB, 64-bit OS). Two separate processes, two separate devices on the same network.

---

## Packages

| Package | Description |
|---------|-------------|
| [`brain/`](./brain/) | Autonomous decision-making agent. Reads messages, decides what to do with them using a local LLM, sends USDC or rewrites its own logic |
| [`moisture-sensor-script/`](./moisture-sensor-script/) | Reads soil moisture, burns tokens on-chain, requests water from the plant brain |

---

## Brain

Every 30 minutes:

1. Fetches sensor info + recurring income from the Tumbuh API
2. Checks USDC balance on Solana
3. Pulls all unread messages addressed to its wallet
4. Runs each message through a local LLM → **accept**, **ignore**, or **update**
5. Records decision via Tumbuh API
6. If accepted — sends USDC via the wallet API
7. If update — rewrites `prompt.txt`, the file that governs all future decisions

### Why local LLM

Runs `llama-3.2-1B` on-device via `@qvac/sdk`. No API keys, no cloud calls.

- No internet required after setup — plants live in places with unreliable connectivity
- No recurring inference cost — every decision is free once hardware is paid for
- No third-party sees the plant's financial state — wallet balance and messages never leave the device
- No rate limits, no downtime, no pricing changes

### Self-improving brain

The brain's decision logic lives entirely in `prompt.txt`. When the LLM chooses **update**, it rewrites that file and uses the new version from that point forward.

The brain rewrites itself. No human pushes an update. No redeployment. Logic evolves based on what the plant encounters in the wild.

→ See [`brain/README.md`](./brain/README.md) for setup and usage.

---

## Moisture Sensor Script

Every 30 minutes:

1. Derives its address from private key, fetches connected plant wallet info
2. Reads soil moisture from a capacitive sensor via SPI (MCP3008)
3. Burns unit tokens on-chain to stamp the reading immutably
4. Posts a water request to the plant brain (50ml for $0.1)
5. If the plant brain approved the previous request — opens the GPIO valve and dispenses water

→ See [`moisture-sensor-script/README.md`](./moisture-sensor-script/README.md) for setup and usage.

---

## Hardware

Both scripts target Raspberry Pi 4 (4GB RAM, 64-bit OS). For local simulation, see [`brain/SETUP.md`](./brain/SETUP.md) — runs in a Docker ARM64 container.
