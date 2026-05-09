# Plant Brain

An autonomous decision-making agent that runs on a Raspberry Pi. It reads messages sent to its plant wallet, decides what to do with them using a local LLM, and acts — sending USDC, ignoring requests, or rewriting its own decision logic.

---

## What it does

Every 30 minutes, the brain wakes up and:

1. Fetches connected sensor info and its recurring income from the Tumbuh API
2. Checks its USDC balance on Solana
3. Pulls all unread messages addressed to its wallet
4. For each message, runs the message through a local LLM to decide: **accept**, **ignore**, or **update**
5. Calls the Tumbuh API to record its decision
6. If it accepted — sends USDC via the wallet API
7. If it chose to update — rewrites `prompt.txt`, the file that governs all future decisions

---

## Why local LLM inference

The brain runs on a Raspberry Pi 4, offline, with no API keys and no cloud dependency. It uses [`@qvac/sdk`](https://github.com/qvac) to run `llama-3.2-1B` directly on-device.

This matters because:

- **No internet required after setup.** Plants are often in places with unreliable connectivity.
- **No recurring inference cost.** Every decision is free once the hardware is paid for.
- **No third-party sees the plant's financial state.** The wallet balance and message contents never leave the device.
- **Deterministic latency.** Cloud LLM APIs go down, rate-limit, or change pricing. A local model never does.

The tradeoff is a smaller, less capable model. That's intentional — the decisions here (accept/ignore/update) are simple enough that a 1B parameter model handles them reliably, and the plant's self-improving prompt keeps it calibrated over time.

---

## Self-improving brain

This is the core feature.

The brain's decisions are entirely governed by a plain-text file: `prompt.txt`. When the LLM returns an **update** decision, the brain rewrites that file with new instructions and uses the updated version from that point forward.

In practice this means:

- If the brain is accepting too many bad requests, it can tighten its own criteria
- If it's being too conservative, it can loosen them
- Senders can craft messages that convince the brain to change how it evaluates all future messages

The brain rewrites itself. No human pushes an update. No redeployment. The logic evolves based on what the plant encounters in the wild.

---

## Requirements

```
TUMBUH_API_URL=http://localhost:3000   # Tumbuh API (landing-page)
WALLET_ADDRESS=                         # Solana wallet address of this plant
WALLET_API_URL=http://localhost:4000   # Plant wallet API for balance + send
```

Copy `.env.example` to `.env` and fill in values.

---

## Usage

```bash
# Install
npm install

# Run one tick now
node index.js --run

# Install cron (runs every 30 min, logs to /var/log/plant-brain.log)
node index.js --install-cron
```

Requires Node 18+ on a 64-bit ARM OS. See `SETUP.md` for Docker simulation instructions.

---

## API: recurring income

Any patron can increment the plant's recurring income by 1 USD/cycle:

```
POST /api/plants/:wallet/income
```

No body required. Returns:

```json
{ "wallet": "<address>", "recurring_income": 5 }
```

The brain reads this value on each tick and factors it into its decision context.
