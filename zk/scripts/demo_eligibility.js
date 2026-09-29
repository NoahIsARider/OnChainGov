"use strict";

/*
    Builds a synthetic — but plutocratic — DAO holder set so the whole
    verifiable-governance pipeline can be exercised end to end without touching
    the network.

    Distribution (80 holders, 1,233,000 credits):

        1  whale     1,000,000   votes FOR
        4  large        50,000   vote  FOR
       15  medium        2,000   vote  AGAINST
       60  small            50   vote  AGAINST

    Under token-weighted tally the whale alone decides the outcome. Under
    quadratic tally the small holders nearly catch up; with a delegate cap the
    result flips to the majority. That contrast is the whole point of the
    anti-plutocracy modes carried over from alphalab.
*/

const { ethers } = require("ethers");
const { BUILD, writeJson } = require("./lib/common.js");

const TIERS = [
  { label: "whale", n: 1, weight: 1_000_000, option: 1 },
  { label: "large", n: 4, weight: 50_000, option: 1 },
  { label: "medium", n: 15, weight: 2_000, option: 0 },
  { label: "small", n: 60, weight: 50, option: 0 },
];

function address(i) {
  return "0x" + ethers.keccak256(ethers.toUtf8Bytes(`holder-${i}`)).slice(26);
}

function main() {
  const members = [];
  const ballots = [];
  let i = 0;

  for (const tier of TIERS) {
    for (let k = 0; k < tier.n; k++) {
      members.push({ id: address(i), weight: tier.weight, tier: tier.label });
      ballots.push({ id: address(i), option: tier.option });
      i += 1;
    }
  }

  writeJson(BUILD + "/eligible.json", {
    schema: "onchaingov.zk.eligibility/1",
    election_id: "onchaingov-demo-1",
    unit: "holder",
    weight: "voting_credits",
    n_members: members.length,
    total_weight: members.reduce((acc, m) => acc + m.weight, 0),
    members,
  });
  writeJson(BUILD + "/ballots.json", {
    schema: "onchaingov.zk.ballots/1",
    election_id: "onchaingov-demo-1",
    ballots,
  });
  writeJson(BUILD + "/election.json", {
    election_id: "onchaingov-demo-1",
    mode: "token-weighted",
    weight_cap: 0,
  });

  console.log(`demo eligible set: ${members.length} holders, ${members.reduce((a, m) => a + m.weight, 0)} credits`);
}

main();
process.exit(0);
