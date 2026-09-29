"use strict";

/*
    Shared helpers for the OnChainGov verifiable-governance pipeline:
    BN254 field arithmetic (via circomlibjs Poseidon) and a sparse Poseidon
    Merkle tree that matches circuits/vote.circom.
*/

const fs = require("fs");
const path = require("path");
const { buildPoseidon } = require("circomlibjs");

const BN254_R = BigInt("21888242871839275222246405745257275088548364400416034343698204186575808495617");

const ROOT = path.resolve(__dirname, "..", "..");
const BUILD = path.join(ROOT, "build");
const CONTRACTS = path.join(ROOT, "contracts");

let _poseidon = null;
async function poseidon() {
  if (!_poseidon) _poseidon = await buildPoseidon();
  return _poseidon;
}

async function hash2(a, b) {
  const p = await poseidon();
  return BigInt(p.F.toObject(p([a, b])));
}

async function hash3(a, b, c) {
  const p = await poseidon();
  return BigInt(p.F.toObject(p([a, b, c])));
}

/**
 * Sparse binary Poseidon Merkle tree. Empty leaves hash to `zero` (0), and every
 * level is folded with the same Poseidon(2) used by the circuit.
 */
class PoseidonMerkleTree {
  constructor(depth, zero = 0n) {
    this.depth = depth;
    this.zero = zero;
    this.leaves = new Array(2 ** depth).fill(zero);
    this.filled = 0;
    this.layers = null;
  }

  async insert(leaf) {
    if (this.filled >= this.leaves.length) throw new Error("tree is full");
    this.leaves[this.filled] = BigInt(leaf);
    const index = this.filled;
    this.filled += 1;
    this.layers = null;
    return index;
  }

  async _build() {
    if (this.layers) return this.layers;
    let layer = this.leaves.slice();
    const layers = [layer];
    while (layer.length > 1) {
      const next = [];
      for (let i = 0; i < layer.length; i += 2) {
        next.push(await hash2(layer[i], layer[i + 1]));
      }
      layers.push(next);
      layer = next;
    }
    this.layers = layers;
    return layers;
  }

  async root() {
    const layers = await this._build();
    return layers[layers.length - 1][0];
  }

  /** Sibling path for `index`, as { pathElements, pathIndices }. */
  async proof(index) {
    const layers = await this._build();
    const pathElements = [];
    const pathIndices = [];
    let idx = index;
    for (let level = 0; level < this.depth; level++) {
      const sibling = idx ^ 1;
      pathElements.push(layers[level][sibling]);
      pathIndices.push(idx % 2);
      idx = Math.floor(idx / 2);
    }
    return { pathElements, pathIndices };
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

/** Normalise a BigInt/decimal-string proof element for snarkjs / ethers. */
function dec(x) {
  return BigInt(x).toString();
}

module.exports = {
  BN254_R,
  ROOT,
  BUILD,
  CONTRACTS,
  poseidon,
  hash2,
  hash3,
  PoseidonMerkleTree,
  readJson,
  writeJson,
  dec,
};
