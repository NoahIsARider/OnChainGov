#!/usr/bin/env bash
#
# One-time trusted setup for the verifiable-governance circuit.
#
#   circuits/vote.circom  ->  build/vote.r1cs, build/vote_js/vote.wasm,
#                             build/vote_final.zkey, build/verification_key.json,
#                             contracts/Verifier.sol
#
# Everything runs locally; no external ptau download is required. The powers-of-tau
# phase here is a *development* ceremony (single contributor) and must not be used
# to secure real funds.
#
# Env:
#   CIRCOM  path to the circom binary          (default: circom on PATH)
#   POWER   powers-of-tau exponent, 2^POWER    (default: 13)
set -euo pipefail

cd "$(dirname "$0")/.."

CIRCOM="${CIRCOM:-circom}"
POWER="${POWER:-13}"

if ! command -v "$CIRCOM" >/dev/null 2>&1 && [ ! -x "$CIRCOM" ]; then
  echo "circom not found. Install the prebuilt binary (see README) or set CIRCOM=/path/to/circom" >&2
  exit 1
fi

SNARKJS="./node_modules/.bin/snarkjs"
if [ ! -x "$SNARKJS" ]; then
  echo "snarkjs not installed - run: npm install" >&2
  exit 1
fi

mkdir -p build

echo "==> compiling circuit"
"$CIRCOM" circuits/vote.circom --r1cs --wasm --sym -l node_modules -o build

echo "==> constraint count"
"$SNARKJS" r1cs info build/vote.r1cs | tee build/r1cs-info.txt

echo "==> powers of tau (local, 2^${POWER})"
"$SNARKJS" powersoftau new bn128 "$POWER" build/pot_0000.ptau -v
"$SNARKJS" powersoftau contribute build/pot_0000.ptau build/pot_0001.ptau \
  --name="onchaingov zk (dev)" -e="onchaingov-$(date +%s)-$RANDOM" -v
"$SNARKJS" powersoftau prepare phase2 build/pot_0001.ptau build/pot_final.ptau -v

echo "==> groth16 setup"
"$SNARKJS" groth16 setup build/vote.r1cs build/pot_final.ptau build/vote_0000.zkey
"$SNARKJS" zkey contribute build/vote_0000.zkey build/vote_final.zkey \
  --name="onchaingov zk (dev)" -e="onchaingov-$(date +%s)-$RANDOM" -v
"$SNARKJS" zkey export verificationkey build/vote_final.zkey build/verification_key.json
"$SNARKJS" zkey export solidityverifier build/vote_final.zkey contracts/Verifier.sol

echo
echo "setup complete:"
echo "  build/vote.r1cs             circuit"
echo "  build/vote_js/vote.wasm     witness generator"
echo "  build/vote_final.zkey       proving key"
echo "  build/verification_key.json verification key"
echo "  contracts/Verifier.sol      on-chain verifier"
