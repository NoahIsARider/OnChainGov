"use strict";

/*
    Real-EVM check of the whole thing.

    Compiles contracts/Verifier.sol (snarkjs output) + contracts/Governance.sol,
    deploys them into an in-process @ethereumjs EVM and casts every proof from
    build/proofs.json. Then it asserts what actually matters:

      * the SNARK verifies inside the EVM, not just in JS
      * the tally matches the mode's semantics (1p1v / token / quadratic / capped)
      * re-spending a nullifier reverts      -> anti-Sybil / anti-double-vote
      * a mutated proof reverts              -> soundness
      * option > 1 reverts                   -> ballot shape

    Results land in build/evm_results.json for scripts/analyze.js.
*/

const fs = require("fs");
const path = require("path");
const solc = require("solc");
const { ethers } = require("ethers");
const { createEVM } = require("@ethereumjs/evm");
const { Address, Account, hexToBytes } = require("@ethereumjs/util");
const { BUILD, CONTRACTS, readJson, writeJson } = require("./lib/common.js");

const OWNER = new Address(hexToBytes("0x" + "11".repeat(20)));

function compile() {
  const sources = {};
  for (const f of fs.readdirSync(CONTRACTS)) {
    if (f.endsWith(".sol")) sources[f] = { content: fs.readFileSync(path.join(CONTRACTS, f), "utf8") };
  }
  const input = {
    language: "Solidity",
    sources,
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "shanghai",
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (out.errors || []).filter((e) => e.severity === "error");
  if (errors.length) throw new Error("solc: " + errors.map((e) => e.formattedMessage).join("\n"));

  const compiled = {};
  for (const file of Object.keys(out.contracts)) {
    for (const name of Object.keys(out.contracts[file])) {
      const c = out.contracts[file][name];
      compiled[name] = { abi: c.abi, bytecode: "0x" + c.evm.bytecode.object };
    }
  }
  return compiled;
}

function effective(weight, mode, cap) {
  const w = BigInt(weight);
  if (mode === 0) return 1n;
  let c = w;
  if (cap > 0n && c > cap) c = cap;
  if (mode === 2) return isqrt(c);
  return c;
}

function isqrt(n) {
  if (n === 0n) return 0n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

async function main() {
  const registry = readJson(BUILD + "/registry.json");
  const proofs = readJson(BUILD + "/proofs.json");
  const compiled = compile();

  const verifierName = Object.keys(compiled).find(
    (n) =>
      compiled[n].bytecode.length > 2 &&
      compiled[n].abi.some((x) => x.type === "function" && x.name === "verifyProof")
  );
  if (!verifierName) throw new Error("no Groth16 verifier contract found");
  const gov = compiled.Governance;
  if (!gov) throw new Error("Governance contract not found");

  const verifierIface = new ethers.Interface(compiled[verifierName].abi);
  const govIface = new ethers.Interface(gov.abi);
  const coder = ethers.AbiCoder.defaultAbiCoder();

  const evm = await createEVM();
  await evm.stateManager.putAccount(OWNER, new Account(10n ** 20n));

  async function deploy(bytecode, ctorTypes = [], ctorValues = []) {
    const data = ctorTypes.length
      ? ethers.concat([bytecode, coder.encode(ctorTypes, ctorValues)])
      : bytecode;
    const res = await evm.runCall({ caller: OWNER, data: hexToBytes(data), gasLimit: 30_000_000n });
    if (res.execResult.exceptionError) throw new Error("deploy failed: " + res.execResult.exceptionError.error);
    return res.createdAddress;
  }

  async function call(to, iface, fn, args = [], gasLimit = 10_000_000n) {
    const data = iface.encodeFunctionData(fn, args);
    const res = await evm.runCall({ caller: OWNER, to, data: hexToBytes(data), gasLimit });
    return res.execResult;
  }

  /** Human-readable revert reason, when the EVM kept the revert data. */
  function revertReason(execResult, iface) {
    if (!execResult.exceptionError) return null;
    const data = ethers.hexlify(execResult.returnValue || "0x");
    if (data && data !== "0x") {
      try {
        const parsed = iface.parseError(data);
        if (parsed) return `${parsed.name}: ${parsed.args.join(", ")}`;
      } catch (e) {
        return data;
      }
    }
    return execResult.exceptionError.error || "reverted";
  }

  const verifierAddr = await deploy(compiled[verifierName].bytecode);
  console.log(`verifier deployed at ${verifierAddr.toString()}`);

  const MODES = [
    { name: "one-person-one-vote", mode: 0, cap: 0n },
    { name: "token-weighted", mode: 1, cap: 0n },
    { name: "quadratic", mode: 2, cap: 0n },
    { name: "quadratic + weight cap 10,000", mode: 2, cap: 10000n },
  ];

  const runs = [];

  for (const cfg of MODES) {
    const govAddr = await deploy(gov.bytecode, ["address", "uint256", "uint256", "uint8", "uint256"], [
      verifierAddr.toString(),
      registry.election.id_num,
      registry.root,
      cfg.mode,
      cfg.cap,
    ]);

    let expectedFor = 0n;
    let expectedAgainst = 0n;
    let cast = 0;

    for (const b of proofs.ballots) {
      const res = await call(govAddr, govIface, "castBallot", [
        b.proof.a,
        b.proof.b,
        b.proof.c,
        b.nullifierHash,
        b.weight,
        b.option,
        b.commitment,
      ]);
      if (res.exceptionError) throw new Error(`${cfg.name}: cast failed - ${res.exceptionError.error}`);
      const eff = effective(b.weight, cfg.mode, cfg.cap);
      if (b.option === 1) expectedFor += eff;
      else expectedAgainst += eff;
      cast += 1;
    }

    const read = async (fn) => {
      const res = await call(govAddr, govIface, fn);
      if (res.exceptionError) throw new Error(`${cfg.name}: read ${fn} failed`);
      return govIface.decodeFunctionResult(fn, ethers.hexlify(res.returnValue))[0];
    };

    const votesFor = await read("votesFor");
    const votesAgainst = await read("votesAgainst");
    const ballots = await read("ballots");

    if (votesFor !== expectedFor || votesAgainst !== expectedAgainst) {
      throw new Error(`${cfg.name}: tally mismatch (${votesFor}/${votesAgainst} vs ${expectedFor}/${expectedAgainst})`);
    }
    if (ballots !== BigInt(cast)) throw new Error(`${cfg.name}: ballot count mismatch`);

    // Negative checks run on a second, freshly deployed election so the revert
    // reasons are the ones under test: a re-used nullifier would otherwise
    // mask an invalid proof.
    const probeAddr = await deploy(gov.bytecode, ["address", "uint256", "uint256", "uint8", "uint256"], [
      verifierAddr.toString(),
      registry.election.id_num,
      registry.root,
      cfg.mode,
      cfg.cap,
    ]);

    const castArgs = (ballot, aOverride) => [
      aOverride || ballot.proof.a,
      ballot.proof.b,
      ballot.proof.c,
      ballot.nullifierHash,
      ballot.weight,
      ballot.option,
      ballot.commitment,
    ];

    // (a) one credential, one ballot: cast, then try to cast again
    const firstCast = await call(probeAddr, govIface, "castBallot", castArgs(proofs.ballots[0]));
    if (firstCast.exceptionError) throw new Error(`${cfg.name}: probe ballot failed to cast`);
    const replayReason = revertReason(
      await call(probeAddr, govIface, "castBallot", castArgs(proofs.ballots[0])),
      govIface
    );
    if (!/nullifier/i.test(replayReason || "")) {
      throw new Error(`${cfg.name}: replayed nullifier was accepted (${replayReason})`);
    }

    // (b) mutated proof: soundness of the SNARK inside the EVM
    const bad = proofs.ballots[1];
    const badA = [bad.proof.a[0], (BigInt(bad.proof.a[1]) + 1n).toString()];
    const badReason = revertReason(
      await call(probeAddr, govIface, "castBallot", castArgs(bad, badA)),
      govIface
    );
    if (!/invalid proof/i.test(badReason || "")) {
      throw new Error(`${cfg.name}: mutated proof accepted (${badReason})`);
    }

    // (c) ballot shape: option must be 0 or 1
    const optBallot = proofs.ballots[2];
    const optReason = revertReason(
      await call(probeAddr, govIface, "castBallot", [
        optBallot.proof.a,
        optBallot.proof.b,
        optBallot.proof.c,
        optBallot.nullifierHash,
        optBallot.weight,
        2,
        optBallot.commitment,
      ]),
      govIface
    );
    if (!/option/i.test(optReason || "")) {
      throw new Error(`${cfg.name}: option=2 accepted (${optReason})`);
    }

    const closeRes = await call(govAddr, govIface, "closeElection");
    if (closeRes.exceptionError) throw new Error(`${cfg.name}: close failed`);

    runs.push({
      mode: cfg.name,
      votes_for: votesFor.toString(),
      votes_against: votesAgainst.toString(),
      ballots: ballots.toString(),
      outcome: votesFor > votesAgainst ? "for" : votesAgainst > votesFor ? "against" : "tie",
      checks: [
        `replay rejected: ${replayReason}`,
        `mutated proof rejected: ${badReason}`,
        `option=2 rejected: ${optReason}`,
        "election closed",
      ],
    });

    console.log(
      `${cfg.name.padEnd(30)} for=${votesFor} against=${votesAgainst} (${votesFor > votesAgainst ? "FOR" : "AGAINST"})`
    );
  }

  writeJson(BUILD + "/evm_results.json", {
    schema: "onchaingov.zk.evm_results/1",
    election_id: registry.election.id,
    root: registry.root,
    ballots_proved: proofs.ballots.length,
    verifier: verifierName,
    runs,
  });
  console.log("\nall EVM checks passed");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
