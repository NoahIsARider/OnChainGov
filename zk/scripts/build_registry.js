"use strict";

/*
    eligible.json  ->  build/registry.json + build/credentials.json

    Turns the eligible-voter set exported by the OnChainGov Python CLI
    (`onchaingov zk eligibility`) into:

      * registry.json     - public: leaf commitments, the Merkle root, indices,
                            plus the election parameters (mode, weight cap)
      * credentials.json  - private: the per-voter secrets (demo stand-in for
                            the credentials a real voter would hold client-side)

    The leaf is Poseidon(secret, weight), exactly what circuits/vote.circom
    re-derives inside the proof, so the published root is the only eligibility
    artefact anyone needs.

    Optional build/election.json overrides the tally parameters:
        { "mode": "one-person-one-vote" | "token-weighted" | "quadratic",
          "weight_cap": 0 }
*/

const fs = require("fs");
const { ethers } = require("ethers");
const { PoseidonMerkleTree, BN254_R, BUILD, writeJson, readJson, poseidon } = require("./lib/common.js");

const DEPTH = Number(process.env.ZK_TREE_DEPTH || 10);
const MODES = { "one-person-one-vote": 0, "token-weighted": 1, quadratic: 2 };

function deriveSecret(electionId, id) {
  const digest = ethers.keccak256(ethers.toUtf8Bytes(`onchaingov-zk:${electionId}:${id}`));
  return BigInt(digest) % BN254_R;
}

function electionIdNum(electionId) {
  return BigInt(ethers.keccak256(ethers.toUtf8Bytes(`onchaingov-zk-election:${electionId}`))) % BN254_R;
}

function loadElection() {
  const file = BUILD + "/election.json";
  if (fs.existsSync(file)) {
    const e = readJson(file);
    return {
      id: e.election_id,
      mode: MODES[e.mode] !== undefined ? MODES[e.mode] : 1,
      modeName: e.mode || "token-weighted",
      weightCap: BigInt(e.weight_cap || 0),
    };
  }
  return { id: "onchaingov-demo-1", mode: 1, modeName: "token-weighted", weightCap: 0n };
}

async function main() {
  const eligiblePath = process.argv[2] || BUILD + "/eligible.json";
  const eligible = readJson(eligiblePath);
  const election = loadElection();
  const electionId = eligible.election_id || election.id;

  const members = eligible.members.slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  if (members.length > 2 ** DEPTH) {
    throw new Error(`eligible set has ${members.length} members, tree depth ${DEPTH} holds ${2 ** DEPTH}`);
  }

  const p = await poseidon();
  const tree = new PoseidonMerkleTree(DEPTH);
  const registryMembers = [];
  const credentials = [];

  for (const m of members) {
    const secret = deriveSecret(electionId, m.id);
    const weight = BigInt(m.weight);
    const leaf = BigInt(p.F.toObject(p([secret, weight])));
    const index = await tree.insert(leaf);
    registryMembers.push({ id: m.id, index, weight: weight.toString(), leaf: leaf.toString() });
    credentials.push({ id: m.id, index, weight: weight.toString(), secret: secret.toString() });
  }

  const root = await tree.root();
  const totalWeight = members.reduce((acc, m) => acc + Number(m.weight), 0);
  const electionMeta = {
    id: electionId,
    id_num: electionIdNum(electionId).toString(),
    mode: election.mode,
    mode_name: election.modeName,
    weight_cap: election.weightCap.toString(),
  };

  writeJson(BUILD + "/registry.json", {
    schema: "onchaingov.zk.registry/1",
    election: electionMeta,
    depth: DEPTH,
    root: root.toString(),
    n_members: members.length,
    total_weight: totalWeight,
    members: registryMembers,
  });
  writeJson(BUILD + "/credentials.json", {
    schema: "onchaingov.zk.credentials/1",
    election_id: electionId,
    note: "demo-only credential store; a real deployment keeps these client-side",
    members: credentials,
  });

  console.log(`election      : ${electionId} (mode=${electionMeta.mode_name}, cap=${electionMeta.weight_cap})`);
  console.log(`registry root : ${root}`);
  console.log(`members       : ${members.length} (depth ${DEPTH}, capacity ${2 ** DEPTH})`);
  console.log(`total weight  : ${totalWeight}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
