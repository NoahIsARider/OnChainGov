"use strict";

/*
    build/{registry,credentials,proofs,evm_results}.json  ->  reports/tally-modes.md

    Two jobs:

      1. Reveal check - recompute Poseidon(option, weight, secret) for every ballot
         and compare it against the on-chain commitment. This shows the ballot is
         binding: the contract never learned the vote, yet anyone can later prove
         what was voted.
      2. Concentration comparison - for each tally mode, compute how concentrated
         the effective voting power is (Gini, Nakamoto coefficient, top-1 share)
         and print the outcome. This is the verifiable analogue of the
         anti-plutocracy metrics used in alphalab.
*/

const fs = require("fs");
const path = require("path");
const { BUILD, ROOT, readJson, hash3 } = require("./lib/common.js");

const MODE_CAP = {
  "one-person-one-vote": 0,
  "token-weighted": 0,
  quadratic: 0,
  "quadratic + weight cap 10,000": 10000,
};

function effective(weight, mode, cap) {
  const w = BigInt(weight);
  if (mode === 0) return 1n;
  let c = w;
  if (cap > 0 && c > BigInt(cap)) c = BigInt(cap);
  if (mode === 2) {
    let x = c;
    if (x === 0n) return 0n;
    let y = (x + 1n) / 2n;
    while (y < x) {
      x = y;
      y = (x + c / x) / 2n;
    }
    return x;
  }
  return c;
}

function gini(values) {
  const v = values.map(Number).sort((a, b) => a - b);
  const n = v.length;
  const total = v.reduce((a, b) => a + b, 0);
  if (n === 0 || total === 0) return 0;
  let acc = 0;
  for (let i = 0; i < n; i++) acc += (i + 1) * v[i];
  return (2 * acc) / (n * total) - (n + 1) / n;
}

function nakamoto(values) {
  const v = values.map(Number).sort((a, b) => b - a);
  const total = v.reduce((a, b) => a + b, 0);
  if (total === 0) return 0;
  let acc = 0;
  for (let i = 0; i < v.length; i++) {
    acc += v[i];
    if (acc * 2 > total) return i + 1;
  }
  return v.length;
}

async function main() {
  const registry = readJson(BUILD + "/registry.json");
  const credentials = readJson(BUILD + "/credentials.json");
  const proofs = readJson(BUILD + "/proofs.json");
  const evm = readJson(BUILD + "/evm_results.json");

  const credById = new Map(credentials.members.map((m) => [m.id, m]));

  // 1. reveal check
  let revealed = 0;
  for (const b of proofs.ballots) {
    const cred = credById.get(b.id);
    const expected = await hash3(BigInt(b.option), BigInt(b.weight), BigInt(cred.secret));
    if (expected.toString() !== b.commitment) throw new Error(`commitment mismatch for ${b.id}`);
    revealed += 1;
  }

  // 2. concentration per mode
  const MODE_NUM = { "one-person-one-vote": 0, "token-weighted": 1, quadratic: 2, "quadratic + weight cap 10,000": 2 };
  const rows = [];
  for (const run of evm.runs) {
    const cap = MODE_CAP[run.mode] || 0;
    const eff = proofs.ballots.map((b) => effective(b.weight, MODE_NUM[run.mode], cap));
    const total = eff.reduce((a, b) => a + b, 0n);
    const top1 = total > 0n ? Number(eff.reduce((a, b) => (a > b ? a : b), 0n)) / Number(total) : 0;
    rows.push({
      mode: run.mode,
      for: run.votes_for,
      against: run.votes_against,
      outcome: run.outcome,
      gini: gini(eff).toFixed(3),
      nakamoto: nakamoto(eff),
      top1: (top1 * 100).toFixed(1) + "%",
    });
  }

  const lines = [];
  lines.push("# Verifiable governance — tally modes");
  lines.push("");
  lines.push(`Election \`${registry.election.id}\` · ${registry.n_members} eligible holders · ` +
    `${proofs.ballots.length} ballots proved · Merkle depth ${registry.depth}`);
  lines.push("");
  lines.push("## Outcome by tally rule");
  lines.push("");
  lines.push("| tally rule | for | against | outcome | Gini of voting power | Nakamoto | top-1 share |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const r of rows) {
    lines.push(`| ${r.mode} | ${r.for} | ${r.against} | **${r.outcome}** | ${r.gini} | ${r.nakamoto} | ${r.top1} |`);
  }
  lines.push("");
  lines.push("## Integrity checks");
  lines.push("");
  lines.push(`- ballot commitments revealed and re-verified with Poseidon: ${revealed}/${proofs.ballots.length}`);
  for (const r of evm.runs) lines.push(`- ${r.mode}: ${r.checks.join(", ")}`);
  lines.push("");
  lines.push("## Reading");
  lines.push("");
  lines.push("Eligibility and one-person-one-vote are enforced by the SNARK and the");
  lines.push("spent-nullifier set, not by a trusted server: the contract cannot tell who");
  lines.push("voted, only that an eligible credential voted once. The tally rule is a");
  lines.push("separate, explicit choice — and the table shows why the choice matters when");
  lines.push("stake is concentrated.");
  lines.push("");

  const out = path.join(ROOT, "reports", "tally-modes.md");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, lines.join("\n"));
  console.log(lines.join("\n"));
  console.log(`\nwrote ${out}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
