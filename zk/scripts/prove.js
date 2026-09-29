"use strict";

/*
    registry.json + credentials.json  ->  build/proofs.json

    Generates one Groth16 ballot proof per voter and verifies every proof in
    process with snarkjs before writing them out. The negative checks the
    on-chain contract will also enforce are run here as well:

      * tampering with a public signal breaks verification
      * two ballots from the same credential share a nullifier
      * a credential outside the eligible set cannot produce a valid proof

    Note on nullifierHash / commitment: the circuit declares them as inputs and
    constrains them to Poseidon(secret, electionId) and Poseidon(option, weight,
    secret). Supplying the values therefore adds no freedom - the R1CS forces
    them - and it keeps the public-signal order equal to the declaration order
    the contract expects.
*/

const snarkjs = require("snarkjs");
const { PoseidonMerkleTree, BUILD, readJson, writeJson, dec, hash2, hash3 } = require("./lib/common.js");

const WASM = BUILD + "/vote_js/vote.wasm";
const ZKEY = BUILD + "/vote_final.zkey";
const VKEY = BUILD + "/verification_key.json";

async function main() {
  const registry = readJson(BUILD + "/registry.json");
  const credentials = readJson(BUILD + "/credentials.json");
  const vKey = readJson(VKEY);
  const electionIdNum = dec(registry.election.id_num);

  // rebuild the same tree so we can hand each voter a Merkle path
  const tree = new PoseidonMerkleTree(registry.depth);
  for (const m of registry.members) await tree.insert(BigInt(m.leaf));
  const root = await tree.root();
  if (root.toString() !== registry.root) throw new Error("registry root mismatch");

  const credByIndex = new Map(credentials.members.map((m) => [m.index, m]));
  const credById = new Map(credentials.members.map((m) => [m.id, m]));

  // ballots: read build/ballots.json when present, else derive deterministically
  let ballots;
  try {
    ballots = readJson(BUILD + "/ballots.json").ballots;
  } catch (e) {
    ballots = registry.members
      .filter((_, i) => i % 2 === 0) // every other holder turns out
      .map((m) => ({ id: m.id, option: Number(BigInt(m.leaf) % 2n) }));
  }

  const proofs = [];
  const nullifiers = new Set();

  for (const b of ballots) {
    // ballots refer to holders by id; the tree index is an implementation detail
    const cred = b.id !== undefined ? credById.get(b.id) : credByIndex.get(b.index);
    if (!cred) throw new Error(`no credential for ballot ${JSON.stringify(b.id ?? b.index)}`);
    const { pathElements, pathIndices } = await tree.proof(cred.index);

    const nullifierHash = await hash2(BigInt(cred.secret), BigInt(electionIdNum));
    const commitment = await hash3(BigInt(b.option), BigInt(cred.weight), BigInt(cred.secret));

    const { proof, publicSignals } = await snarkjs.groth16.fullProve(
      {
        root: registry.root,
        electionId: electionIdNum,
        nullifierHash: nullifierHash.toString(),
        commitment: commitment.toString(),
        secret: cred.secret,
        weight: cred.weight,
        option: String(b.option),
        pathElements: pathElements.map((x) => x.toString()),
        pathIndices: pathIndices.map((x) => x.toString()),
      },
      WASM,
      ZKEY
    );

    if (publicSignals.length !== 4) {
      throw new Error(`expected 4 public signals, got ${publicSignals.length}`);
    }
    const [pRoot, pElection, pNullifier, pCommitment] = publicSignals;
    if (pRoot !== registry.root) throw new Error("proof root mismatch");
    if (pElection !== electionIdNum) throw new Error("proof election mismatch");
    if (pNullifier !== nullifierHash.toString()) throw new Error("proof nullifier mismatch");
    if (pCommitment !== commitment.toString()) throw new Error("proof commitment mismatch");

    if (!(await snarkjs.groth16.verify(vKey, publicSignals, proof))) {
      throw new Error(`proof for ${cred.id} failed verification`);
    }

    // negative check: a mutated public signal must not verify
    const tampered = publicSignals.slice();
    tampered[3] = (BigInt(tampered[3]) + 1n).toString();
    if (await snarkjs.groth16.verify(vKey, tampered, proof)) {
      throw new Error("tampered signal verified - circuit is broken");
    }

    if (nullifiers.has(pNullifier)) throw new Error(`duplicate nullifier ${pNullifier}`);
    nullifiers.add(pNullifier);

    proofs.push({
      id: cred.id,
      index: cred.index,
      weight: cred.weight,
      option: Number(b.option),
      nullifierHash: pNullifier,
      commitment: pCommitment,
      proof: {
        a: [proof.pi_a[0], proof.pi_a[1]],
        b: [
          [proof.pi_b[0][1], proof.pi_b[0][0]],
          [proof.pi_b[1][1], proof.pi_b[1][0]],
        ],
        c: [proof.pi_c[0], proof.pi_c[1]],
      },
      publicSignals,
    });
  }

  // negative check: an outsider (secret not in the tree) cannot prove eligibility
  let rejected = 0;
  {
    const { pathElements, pathIndices } = await tree.proof(1);
    const outsiderSecret = BigInt(credentials.members[0].secret) + 12345n;
    const nf = await hash2(outsiderSecret, BigInt(electionIdNum));
    const com = await hash3(1n, 1n, outsiderSecret);
    let produced = false;
    try {
      await snarkjs.groth16.fullProve(
        {
          root: registry.root,
          electionId: electionIdNum,
          nullifierHash: nf.toString(),
          commitment: com.toString(),
          secret: outsiderSecret.toString(),
          weight: "1",
          option: "1",
          pathElements: pathElements.map((x) => x.toString()),
          pathIndices: pathIndices.map((x) => x.toString()),
        },
        WASM,
        ZKEY
      );
      produced = true;
    } catch (err) {
      produced = false;
    }
    if (produced) throw new Error("outsider produced a proof - membership is not enforced");
    rejected += 1;
  }

  writeJson(BUILD + "/proofs.json", {
    schema: "onchaingov.zk.proofs/1",
    election: registry.election,
    root: registry.root,
    ballots: proofs,
  });

  console.log(`proved ${proofs.length} ballots, rejected ${rejected} outsider attempt(s)`);
  console.log(`unique nullifiers: ${nullifiers.size}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
