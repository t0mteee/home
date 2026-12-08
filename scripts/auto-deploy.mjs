#!/usr/bin/env node
/**
 * Auto-deploying supervisor for Hem Energipanel.
 *
 * Runs the production Express server and automatically checks GitHub (origin/main)
 * every 20 seconds (or immediately when .data/trigger-update is created from the UI).
 * When a new commit lands on main:
 *   1. git pull --ff-only origin main
 *   2. npm install (only if package.json or package-lock.json changed)
 *   3. npm run build (while the old server stays online)
 *   4. Cleanly restarts the Express server with zero manual SSH needed!
 */

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, '.data');
const STATUS_FILE = path.join(DATA_DIR, 'deploy-status.json');
const TRIGGER_FILE = path.join(DATA_DIR, 'trigger-update');
const POLL_INTERVAL_MS = 20_000;

let child = null;
let shuttingDown = false;
let updating = false;
let lastStatus = 'Redo — bevakar GitHub main var 20:e sekund.';
let lastUpdatedAt = null;
let currentCommit = 'okänd';

function log(msg) {
  const ts = new Date().toLocaleTimeString('sv-SE');
  console.log(`[AutoDeploy ${ts}] ${msg}`);
}

async function runCmd(cmd, args, timeoutMs = 180_000) {
  const { stdout, stderr } = await execFileAsync(cmd, args, {
    cwd: ROOT,
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
    env: { ...process.env, NODE_ENV: 'production' },
  });
  return { stdout: stdout.trim(), stderr: stderr.trim() };
}

async function getCommitShort(ref = 'HEAD') {
  try {
    const { stdout } = await runCmd('git', ['rev-parse', '--short', ref], 10_000);
    return stdout || 'okänd';
  } catch {
    return 'okänd';
  }
}

function writeStatus() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(
      STATUS_FILE,
      JSON.stringify(
        {
          autoDeployActive: true,
          pid: process.pid,
          commit: currentCommit,
          updating,
          lastStatus,
          lastUpdatedAt,
          heartbeatAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      'utf-8',
    );
  } catch {
    // non-fatal
  }
}

function startServer() {
  if (shuttingDown) return;
  const tsxBin = path.join(ROOT, 'node_modules', '.bin', 'tsx');
  const cmd = fs.existsSync(tsxBin) ? tsxBin : 'npx';
  const args = fs.existsSync(tsxBin) ? ['server/index.ts'] : ['tsx', 'server/index.ts'];

  log(`Startar server (${currentCommit})...`);
  child = spawn(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOME_ENERGY_SUPERVISOR: '1',
    },
  });

  const spawned = child;
  spawned.on('exit', (code, signal) => {
    if (child === spawned) child = null;
    if (shuttingDown || updating) return;
    log(`Servern avslutades (code=${code}, signal=${signal}). Startar om om 3s...`);
    setTimeout(() => startServer(), 3000);
  });
}

async function stopServer() {
  if (!child) return;
  const proc = child;
  return new Promise((resolve) => {
    const forceTimer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 5000);

    proc.once('exit', () => {
      clearTimeout(forceTimer);
      if (child === proc) child = null;
      resolve();
    });

    try {
      proc.kill('SIGTERM');
    } catch {
      clearTimeout(forceTimer);
      resolve();
    }
  });
}

async function checkAndDeploy(manual = false) {
  if (updating || shuttingDown) return;
  updating = true;
  if (manual) {
    lastStatus = 'Söker efter uppdateringar från GitHub…';
    writeStatus();
  }

  try {
    await runCmd('git', ['fetch', 'origin', 'main'], 25_000);
    const { stdout: localSha } = await runCmd('git', ['rev-parse', 'HEAD'], 10_000);
    const { stdout: remoteSha } = await runCmd('git', ['rev-parse', 'origin/main'], 10_000);

    if (localSha === remoteSha) {
      currentCommit = localSha.slice(0, 7);
      if (manual) {
        lastStatus = `Redan senaste versionen (${currentCommit}).`;
      }
      updating = false;
      writeStatus();
      return;
    }

    log(`Ny commit hittad på GitHub (${localSha.slice(0, 7)} -> ${remoteSha.slice(0, 7)}). Uppdaterar...`);
    lastStatus = `Hämtar och bygger ${remoteSha.slice(0, 7)}…`;
    writeStatus();

    const { stdout: diffFiles } = await runCmd(
      'git',
      ['diff', '--name-only', localSha, remoteSha],
      10_000,
    );
    const depsChanged = /package(-lock)?\.json/m.test(diffFiles);

    await runCmd('git', ['pull', '--ff-only', 'origin', 'main'], 30_000);

    if (depsChanged) {
      log('package.json ändrades — kör npm install...');
      await runCmd('npm', ['install', '--no-audit', '--no-fund'], 180_000);
    }

    log('Bygger ny version (npm run build)...');
    await runCmd('npm', ['run', 'build'], 180_000);

    currentCommit = await getCommitShort('HEAD');
    lastUpdatedAt = new Date().toISOString();
    lastStatus = `Uppdaterad till ${currentCommit} och omstartad.`;
    log(`Bygge klart (${currentCommit}) — startar om servern!`);
    writeStatus();

    await stopServer();
    updating = false;
    writeStatus();
    startServer();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log(`Uppdatering misslyckades (behåller nuvarande version): ${msg}`);
    lastStatus = `Uppdateringsfel: ${msg.slice(0, 140)}`;
    updating = false;
    writeStatus();
    if (!child && !shuttingDown) startServer();
  }
}

async function main() {
  currentCommit = await getCommitShort('HEAD');
  // Ensure dist/ exists on very first boot
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    log('dist/ saknas — bygger innan start...');
    await runCmd('npm', ['run', 'build'], 180_000);
  }

  writeStatus();
  startServer();

  // Poll GitHub every 20s
  setInterval(() => {
    checkAndDeploy(false);
  }, POLL_INTERVAL_MS);

  // Watch trigger file from UI every 2s for instant 1-click updates
  setInterval(() => {
    if (fs.existsSync(TRIGGER_FILE)) {
      try {
        fs.unlinkSync(TRIGGER_FILE);
      } catch {
        // ignore
      }
      log('Manuell uppdatering begärd från webbläsaren.');
      checkAndDeploy(true);
    }
    writeStatus();
  }, 2000);
}

const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  log('Stänger av supervisor och server...');
  await stopServer();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main().catch((err) => {
  console.error('[AutoDeploy] Fatal error:', err);
  process.exit(1);
});
