#!/usr/bin/env node
// Тонкая обёртка гейта ekranchik-modern: данные шагов — gate.steps.mjs, CLI,
// прогон и JSON — канонический движок gate-engine.mjs (ADR-023, фаза 2).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { gateEngine } from "./gate-engine.mjs";
import { STEPS } from "./gate.steps.mjs";

const { colors: c, isMainModule, runGate } = gateEngine;

export { STEPS };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IS_WIN = process.platform === "win32";

function which(bin) {
  const result = spawnSync(IS_WIN ? "where" : "which", [bin], {
    encoding: "utf8",
    windowsHide: true,
  });
  return result.status === 0;
}

const toolCache = new Map();

function resolveTool(name) {
  if (toolCache.has(name)) return toolCache.get(name);
  let resolved = null;
  if (which(name)) {
    resolved = { path: name, via: "PATH" };
  } else if (which("mise")) {
    const probe = spawnSync("mise", ["which", name], { encoding: "utf8", windowsHide: true });
    const line = (probe.stdout || "")
      .split(/\r?\n/)
      .map((value) => value.trim())
      .find(Boolean);
    if (probe.status === 0 && line && fs.existsSync(line)) {
      resolved = { path: line, via: "mise" };
    }
  }
  toolCache.set(name, resolved);
  return resolved;
}

export function commandFor(step) {
  if (!step.tool) return step.command;
  const resolved = resolveTool(step.tool);
  if (!resolved) return step.command;
  const bin = /\s/.test(resolved.path) ? `"${resolved.path}"` : resolved.path;
  const prefix = `${step.tool} `;
  return step.command.startsWith(prefix)
    ? `${bin}${step.command.slice(step.tool.length)}`
    : step.command;
}

function prepareStep(step) {
  if (step.tool && !resolveTool(step.tool)) {
    return {
      missing: `${step.tool} не найден: PATH и \`mise which ${step.tool}\` пусты — запусти mise install`,
    };
  }
  return {
    command: commandFor(step),
    cwd: path.resolve(ROOT, step.cwd || "."),
    env: { ...process.env, ...step.env },
    timeout: step.timeout ?? 600_000,
    shell: true,
  };
}

function doctor() {
  console.log(c.bold("doctor"));
  const bins = ["node", "npm", "npx", "git", "mise", "hk", "ruff", "oxlint", "oxfmt", "knip"];
  for (const bin of bins) {
    const resolved = resolveTool(bin);
    const mark = resolved ? c.green("✔") : c.red("✖");
    const note = resolved && resolved.via === "mise" ? c.dim(` (mise: ${resolved.path})`) : "";
    console.log(`  ${mark} ${bin}${note}`);
  }
  console.log(`  ${c.dim("·")} node ${process.versions.node}`);
  const docs = spawnSync(process.execPath, ["scripts/check-docs.mjs"], {
    cwd: ROOT,
    encoding: "utf8",
    windowsHide: true,
  });
  console.log(`  ${docs.status === 0 ? c.green("✔") : c.red("✖")} docs-sync`);
  if (docs.status !== 0) process.exitCode = 1;
  const dirty = spawnSync("git", ["status", "--porcelain"], {
    cwd: ROOT,
    encoding: "utf8",
    windowsHide: true,
  });
  const dirtyLines = (dirty.stdout ?? "").trim();
  if (dirtyLines) {
    console.log(
      c.yellow(`  ! рабочее дерево грязное (${dirtyLines.split(/\r?\n/).length} файлов)`),
    );
  }
  console.log(
    c.yellow(
      "  ! guard-tree — не шаг гейта: проверка «запись в чужое дерево» требует списка разрешённых корней",
    ),
  );
}

export function main() {
  return runGate({
    root: ROOT,
    steps: STEPS,
    defaultTier: "gate",
    fastBudgetMs: 60_000,
    prepareStep,
    doctor,
    computeExit: ({ failCount, missingCount, overBudget, opts }) =>
      failCount > 0 || (opts.strict && (missingCount > 0 || overBudget)) ? 1 : 0,
  });
}

if (isMainModule(import.meta.url)) {
  main().then((code) => {
    process.exitCode = code;
  });
}
