import { execSync, spawnSync } from "child_process";
import * as path from "path";
import * as fs from "fs";
import {
  loadModel,
  LLAMA_3_2_1B_INST_Q4_0,
  completion,
  unloadModel,
} from "@qvac/sdk";

// ─── Config ───────────────────────────────────────────────────────────────────

const API_URL = (process.env.TUMBUH_API_URL ?? "http://localhost:3000").replace(/\/$/, "");
const WALLET_ADDRESS = process.env.WALLET_ADDRESS;
const WALLET_API_URL = (process.env.WALLET_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const PROMPT_FILE = path.resolve(path.dirname(process.argv[1]), "prompt.txt");

const DEFAULT_PROMPT = `You are the brain of an autonomous plant. You receive messages asking for money (USDC).
Decide how to respond to each message. You have three possible actions:
- accept: send money to the requester
- ignore: do not send money
- update: update your decision-making prompt

Only send money if the request is legitimate and you have sufficient funds.
Be conservative — your funds are limited.`;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function requireEnv() {
  const missing = ["TUMBUH_API_URL", "WALLET_ADDRESS", "WALLET_API_URL"].filter(
    (k) => !process.env[k]
  );
  if (missing.length) {
    console.error(`Missing required env vars: ${missing.join(", ")}`);
    console.error("Copy .env.example to .env and fill in values.");
    process.exit(1);
  }
}

function loadPrompt() {
  try {
    return fs.readFileSync(PROMPT_FILE, "utf8").trim();
  } catch {
    return DEFAULT_PROMPT;
  }
}

function savePrompt(newPrompt) {
  fs.writeFileSync(PROMPT_FILE, newPrompt, "utf8");
  console.log("Prompt updated and saved.");
}

// ─── API calls ────────────────────────────────────────────────────────────────

async function getSensorInfo() {
  const url = `${API_URL}/api/sensors?plant_wallet=${encodeURIComponent(WALLET_ADDRESS)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET /api/sensors failed: ${res.status}`);
  const data = await res.json();
  return {
    sensors: data.sensors ?? [],
    recurring_income: data.recurring_income ?? 0,
  };
}

async function getUsdcBalance() {
  const res = await fetch(`${WALLET_API_URL}/balance`);
  if (!res.ok) throw new Error(`GET /balance failed: ${res.status}`);
  const data = await res.json();
  // Expect { usdc: number } or { balance: number }
  return typeof data.usdc === "number" ? data.usdc : (data.balance ?? 0);
}

async function getUnreadMessages() {
  const res = await fetch(`${API_URL}/api/chat?to=${encodeURIComponent(WALLET_ADDRESS)}&unread=true`);
  if (!res.ok) throw new Error(`GET /api/chat failed: ${res.status}`);
  const data = await res.json();
  return data.messages ?? [];
}

async function updateMessage(messageId, action, body) {
  const payload = { action };
  if (body !== undefined) payload.body = body;
  const res = await fetch(`${API_URL}/api/chat/${messageId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`PATCH /api/chat/${messageId} failed ${res.status}: ${text}`);
  }
  return res.json();
}

async function sendUsdc(toAddress, amount) {
  const res = await fetch(`${WALLET_API_URL}/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: toAddress, amount }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`POST /send failed ${res.status}: ${text}`);
  }
  return res.json();
}

// ─── LLM decision via qvac ────────────────────────────────────────────────────

async function decide(modelId, systemPrompt, messageBody, usdcBalance, recurringIncome) {
  const history = [
    {
      role: "user",
      content: `${systemPrompt}

Your current USDC balance: ${usdcBalance}
Your recurring income: ${recurringIncome} USD/cycle

Message received:
${messageBody}

Respond with exactly one of these actions and nothing else:
- If you decide to send money: ACCEPT <amount>
- If you decide to ignore: IGNORE
- If you want to update your decision prompt: UPDATE <new prompt text>`,
    },
  ];

  const result = completion({ modelId, history, stream: false });
  let output = "";

  // Handle both streaming and non-streaming response
  if (result.tokenStream) {
    for await (const token of result.tokenStream) {
      output += token;
    }
  } else if (result.text) {
    output = result.text;
  } else {
    output = String(result);
  }

  return output.trim();
}

function parseDecision(raw) {
  const upper = raw.toUpperCase();
  if (upper.startsWith("ACCEPT")) {
    const match = raw.match(/ACCEPT\s+([\d.]+)/i);
    const amount = match ? parseFloat(match[1]) : 50.0;
    return { action: "accept", amount };
  }
  if (upper.startsWith("UPDATE")) {
    const newPrompt = raw.replace(/^UPDATE\s*/i, "").trim();
    return { action: "update", newPrompt };
  }
  return { action: "ignore" };
}

// ─── Main tick ────────────────────────────────────────────────────────────────

async function tick() {
  console.log(`\n[${new Date().toISOString()}] ── Tick start`);
  console.log(`Plant wallet: ${WALLET_ADDRESS}`);

  // Step 0: Get sensor info + recurring income
  let recurringIncome = 0;
  try {
    const info = await getSensorInfo();
    recurringIncome = info.recurring_income;
    console.log(`Sensors connected: ${info.sensors.length} | Recurring income: ${recurringIncome} USD`);
  } catch (e) {
    console.warn("Could not fetch sensor info:", e.message);
  }

  // Step 1: Get USDC balance
  let usdcBalance = 0;
  try {
    usdcBalance = await getUsdcBalance();
    console.log(`USDC balance: ${usdcBalance}`);
  } catch (e) {
    console.warn("Could not fetch USDC balance:", e.message);
  }

  // Step 2: Get unread messages
  let messages = [];
  try {
    messages = await getUnreadMessages();
    console.log(`Unread messages: ${messages.length}`);
  } catch (e) {
    console.warn("Could not fetch messages:", e.message);
    return;
  }

  if (messages.length === 0) {
    console.log("No unread messages. Done.");
    console.log(`[${new Date().toISOString()}] ── Tick complete\n`);
    return;
  }

  // Load model once for all messages
  let modelId;
  const systemPrompt = loadPrompt();

  try {
    modelId = await loadModel({
      modelSrc: LLAMA_3_2_1B_INST_Q4_0,
      modelType: "llm",
      onProgress: (p) => process.stdout.write(`\rLoading model: ${Math.round(p * 100)}%`),
    });
    process.stdout.write("\n");
    console.log("Model loaded.");
  } catch (e) {
    console.error("Failed to load qvac model:", e.message);
    return;
  }

  try {
    // Step 3: Process each message
    for (const msg of messages) {
      console.log(`\nProcessing message ${msg.id} from ${msg.from}`);
      console.log(`  Body: ${msg.body}`);

      let rawDecision;
      try {
        rawDecision = await decide(modelId, systemPrompt, msg.body, usdcBalance, recurringIncome);
      } catch (e) {
        console.error(`  Decision failed for msg ${msg.id}:`, e.message);
        continue;
      }

      console.log(`  Decision: ${rawDecision}`);
      const decision = parseDecision(rawDecision);

      // Step 4: Call update message API
      try {
        if (decision.action === "update") {
          await updateMessage(msg.id, "update_code", decision.newPrompt);
          savePrompt(decision.newPrompt);
        } else {
          await updateMessage(msg.id, decision.action);
        }
        console.log(`  Updated message ${msg.id} → action: ${decision.action}`);
      } catch (e) {
        console.error(`  Failed to update message ${msg.id}:`, e.message);
        continue;
      }

      // Step 5: If accepted, send USDC
      if (decision.action === "accept") {
        const amount = decision.amount;
        console.log(`  Sending ${amount} USDC to ${msg.from}...`);
        try {
          const result = await sendUsdc(msg.from, amount);
          console.log(`  Sent. Response:`, JSON.stringify(result));
          usdcBalance = Math.max(0, usdcBalance - amount);
        } catch (e) {
          console.error(`  Send failed:`, e.message);
        }
      }
    }
  } finally {
    await unloadModel({ modelId }).catch(() => {});
    console.log("Model unloaded.");
  }

  console.log(`[${new Date().toISOString()}] ── Tick complete\n`);
}

// ─── Cron setup ───────────────────────────────────────────────────────────────

function installCron() {
  const scriptDir = path.resolve(path.dirname(process.argv[1]));
  const envFile = path.join(scriptDir, ".env");
  const nodeBin = execSync("which node").toString().trim();
  const cronCmd =
    `*/30 * * * * set -a && . ${envFile} && set +a && ${nodeBin} ${scriptDir}/index.js --run >> /var/log/plant-brain.log 2>&1`;

  try {
    const existing = execSync("crontab -l 2>/dev/null || echo ''").toString();
    if (existing.includes("plant-brain") || existing.includes("index.js --run")) {
      console.log("Cron already installed.");
      return;
    }
    const updated = existing.trimEnd() + "\n" + cronCmd + "\n";
    spawnSync("crontab", ["-"], { input: updated, encoding: "utf8" });
    console.log("Cron installed:\n  " + cronCmd);
  } catch (e) {
    console.error("Failed to install cron:", e);
  }
}

// ─── Entrypoint ───────────────────────────────────────────────────────────────

if (process.argv.includes("--run")) {
  requireEnv();
  tick().catch((e) => {
    console.error("Tick error:", e);
    process.exit(1);
  });
} else if (process.argv.includes("--install-cron")) {
  requireEnv();
  installCron();
} else {
  console.log(`
Usage:
  node index.js --run            Run one tick now
  node index.js --install-cron  Install cron job (runs every 30 min)
`);
}
