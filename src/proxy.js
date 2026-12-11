// Proxy & upgradeability detection for one EVM contract address.
//
// Strategy, in order — every step reads on-chain state, nothing is
// guessed from the bytecode alone:
//
//   1. eth_getCode — no code at all means EOA / empty address.
//   2. EIP-1167 minimal proxy — the runtime bytecode itself embeds the
//      implementation address (363d3d373d3d3d363d73<impl>5af4...).
//   3. EIP-1967 storage slots — implementation, admin and beacon slots
//      (keccak256("eip1967.proxy.implementation") - 1, etc.).
//   3b. ZeppelinOS slots — the pre-EIP-1967 equivalents
//      (keccak256("org.zeppelinos.proxy.implementation"), etc.), used by
//      AdminUpgradeabilityProxy deployments such as USDC. EIP-1967 wins
//      when both standards are set; the admin/implementation getters of
//      these proxies revert for non-admin callers (ifAdmin guard), so the
//      slots are read directly instead of calling the getters.
//   4. UUPS — proxiableUUID() (0x52d1902d) returns the EIP-1967
//      implementation slot, proving the logic contract is UUPS.
//   5. Beacon — the beacon slot's contract answers implementation()
//      (0x5c60da1b) with the current logic address.
//   6. Diamond (EIP-2535) — facets() (0x7a0ed627) returns a non-empty
//      facet list, so the contract routes calls through a loupe.
//
// Verdicts:
//   NOT_A_CONTRACT — no code at the address (EOA or never deployed)
//   DELEGATED_EOA  — EOA with EIP-7702 delegation code (0xef0100…)
//   NOT_A_PROXY    — a plain contract; not proxy-upgradeable
//   MINIMAL_PROXY  — EIP-1167 clone; implementation baked into bytecode,
//                    not upgradeable
//   TRANSPARENT    — EIP-1967 proxy with an admin (OpenZeppelin style)
//   ZOS_TRANSPARENT — ZeppelinOS proxy with an admin (pre-EIP-1967 slots)
//   ZOS_PROXY      — ZeppelinOS implementation slot set, no admin found
//   UUPS           — EIP-1967 proxy whose logic upgrades itself
//   BEACON         — EIP-1967 or ZeppelinOS beacon proxy; logic shared
//                    via the beacon
//   GENERIC_1967   — EIP-1967 implementation slot set, pattern unclear
//   DIAMOND        — EIP-2535 diamond; upgradeable via diamondCut
//   BROKEN         — proxy slots point at an address with no code

import {
  ethCallSoft, ethGetCode, ethGetStorageAt,
  addressAt, addressFromWord, isEmptyCode,
} from './rpc.js';

// keccak256("eip1967.proxy.implementation") - 1
export const IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
// keccak256("eip1967.proxy.admin") - 1
export const ADMIN_SLOT = '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103';
// keccak256("eip1967.proxy.beacon") - 1
export const BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d';
// keccak256("org.zeppelinos.proxy.implementation") — ZeppelinOS /
// AdminUpgradeabilityProxy era (e.g. USDC on Ethereum). Verified against
// the USDC proxy bytecode, which embeds this exact PUSH32 constant.
export const ZOS_IMPL_SLOT = '0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3';
// keccak256("org.zeppelinos.proxy.admin")
export const ZOS_ADMIN_SLOT = '0x10d6a54a4754c8869d6886b5f5d7fbfa5b4522237ea5c60d11bc4e7a1ff9390b';
// keccak256("org.zeppelinos.proxy.beacon")
export const ZOS_BEACON_SLOT = '0xbc7cd75a20ee27fd9adebab32041f755214dbc6bffa90cc0225b39da2e5c2d3b';

const PROXIABLE_UUID = '0x52d1902d'; // proxiableUUID()
const BEACON_IMPLEMENTATION = '0x5c60da1b'; // implementation()
const DIAMOND_FACETS = '0x7a0ed627'; // facets()

const EIP1167_PREFIX = '363d3d373d3d3d363d73';
const EIP1167_SUFFIX = '5af43d82803e903d91602b57fd5bf3';

// Pure: pull the implementation out of EIP-1167 minimal-proxy runtime
// code, or return null when the code is not a minimal proxy.
export function minimalProxyImplementation(code) {
  if (!code) return null;
  const body = code.toLowerCase().replace(/^0x/, '');
  if (body.length !== 90) return null; // 45 bytes exactly
  if (!body.startsWith(EIP1167_PREFIX)) return null;
  if (!body.endsWith(EIP1167_SUFFIX)) return null;
  return '0x' + body.slice(20, 60);
}

export function isEip1167(code) {
  return minimalProxyImplementation(code) !== null;
}

// Pure: pull the delegate out of EIP-7702 delegation code
// (0xef0100 + 20-byte delegate address), or null.
export function eip7702Delegate(code) {
  if (!code) return null;
  const body = code.toLowerCase().replace(/^0x/, '');
  if (body.length !== 46 || !body.startsWith('ef0100')) return null;
  return '0x' + body.slice(6, 46);
}

// Pure: classify from already-fetched facts. `inspect()` below gathers
// the facts; this function is what the tests exercise directly.
export function classify(facts) {
  const notes = [];
  // Which storage-slot standard the proxy markers came from. Callers
  // that build facts by hand (tests) omit the flavor fields; an
  // EIP-1967 reading is the default for a set slot.
  const slotStandard = (facts.implSlot || facts.adminSlot || facts.beaconSlot)
    ? (facts.slotStandard || 'EIP-1967')
    : null;
  const result = {
    address: facts.address,
    codeSize: facts.codeSize,
    proxyType: null,
    slotStandard,
    implementation: null,
    admin: null,
    adminIsContract: null,
    beacon: null,
    facets: null,
    upgradeable: false,
    verdict: null,
    notes,
  };

  if (facts.codeSize === 0) {
    result.verdict = 'NOT_A_CONTRACT';
    notes.push('no code at this address — an EOA, or a contract that was never deployed here');
    return result;
  }

  // 0. EIP-7702 delegation — an EOA whose execution is delegated to
  // another contract. Not a proxy, but the account's behaviour is
  // whatever the delegate says, and the owner can re-delegate.
  const delegate = eip7702Delegate(facts.code);
  if (delegate) {
    result.proxyType = 'EIP-7702 delegated account';
    result.implementation = delegate;
    result.verdict = 'DELEGATED_EOA';
    notes.push(`an EOA that delegated execution to ${delegate} (EIP-7702)`);
    notes.push('not a proxy — but every call this account makes runs the delegate code');
    notes.push('the owner can replace or revoke the delegation by signing a new authorization');
    return result;
  }

  // 1. EIP-1167 minimal proxy — implementation is baked into the bytecode.
  const cloneImpl = minimalProxyImplementation(facts.code);
  if (cloneImpl) {
    result.proxyType = 'EIP-1167 minimal proxy';
    result.implementation = cloneImpl;
    result.verdict = 'MINIMAL_PROXY';
    notes.push('implementation is baked into the proxy bytecode — the logic address cannot change');
    notes.push('clones share one implementation; a bug in it hits every clone');
    return result;
  }

  // 2. Diamond — facets() answers with at least one facet.
  if (facts.facets && facts.facets.count > 0) {
    result.proxyType = 'EIP-2535 Diamond';
    result.facets = facts.facets.count;
    result.upgradeable = true;
    result.verdict = 'DIAMOND';
    notes.push(`${facts.facets.count} facet(s) registered — calls route through the diamond loupe`);
    notes.push('upgradeable via diamondCut(); check who can call it before trusting the logic');
    return result;
  }

  // 3. Proxy storage slots (EIP-1967 or ZeppelinOS, resolved in inspect()).
  const impl = facts.implSlot;
  const admin = facts.adminSlot;
  const beacon = facts.beaconSlot;

  if (beacon) {
    result.proxyType = slotStandard === 'ZeppelinOS'
      ? 'ZeppelinOS Beacon proxy'
      : 'EIP-1967 Beacon proxy';
    result.beacon = beacon;
    result.implementation = facts.beaconImplementation || null;
    result.upgradeable = true;
    result.verdict = 'BEACON';
    notes.push('logic address comes from the beacon — one beacon upgrade changes every proxy pointing at it');
    if (facts.beaconImplementation) {
      notes.push(`beacon currently points at ${facts.beaconImplementation}`);
    } else if (facts.beaconCodeSize === 0) {
      notes.push('WARNING: beacon holds no code — implementation() cannot resolve');
    } else {
      notes.push('WARNING: beacon did not answer implementation() — logic address unknown');
    }
    return result;
  }

  if (impl) {
    result.implementation = impl;
    if (facts.implCodeSize === 0) {
      result.proxyType = slotStandard === 'ZeppelinOS'
        ? 'ZeppelinOS proxy'
        : 'EIP-1967 proxy';
      result.verdict = 'BROKEN';
      notes.push('WARNING: implementation slot points at an address with NO code — every call will fail');
      return result;
    }
    if (admin) {
      result.admin = admin;
      result.adminIsContract = facts.adminCodeSize > 0;
      result.upgradeable = true;
      if (slotStandard === 'ZeppelinOS') {
        result.proxyType = 'Transparent proxy (ZeppelinOS)';
        result.verdict = 'ZOS_TRANSPARENT';
        notes.push(`admin ${admin} can replace the implementation at any time`);
        notes.push('values read from the pre-EIP-1967 org.zeppelinos.proxy.* slots — this proxy\'s implementation()/admin() getters revert for non-admin callers (ifAdmin guard)');
      } else {
        result.proxyType = 'Transparent proxy (EIP-1967)';
        result.verdict = 'TRANSPARENT';
        notes.push(`admin ${admin} can replace the implementation at any time`);
      }
      if (facts.adminCodeSize === 0) {
        notes.push('WARNING: admin is an EOA — a single private key controls upgrades');
      } else {
        notes.push('admin is a contract (ProxyAdmin / multisig / timelock) — check its owner before trusting it');
      }
      return result;
    }
    if (facts.proxiableUuidMatches) {
      result.proxyType = 'UUPS proxy (EIP-1967 + ERC-1822)';
      result.upgradeable = true;
      result.verdict = 'UUPS';
      notes.push('logic contract upgrades itself via proxiableUUID — whoever controls upgradeTo() controls the logic');
      return result;
    }
    if (slotStandard === 'ZeppelinOS') {
      result.proxyType = 'ZeppelinOS proxy (generic)';
      result.upgradeable = true;
      result.verdict = 'ZOS_PROXY';
      notes.push('implementation slot is set but no admin slot — upgrade path is unclear, treat as upgradeable');
      return result;
    }
    result.proxyType = 'EIP-1967 proxy (generic)';
    result.upgradeable = true;
    result.verdict = 'GENERIC_1967';
    notes.push('implementation slot is set but no admin slot and no proxiableUUID — upgrade path is unclear, treat as upgradeable');
    return result;
  }

  // 4. Nothing matched: a plain contract.
  result.proxyType = 'none';
  result.verdict = 'NOT_A_PROXY';
  notes.push('no proxy markers: no EIP-1967 slots, no EIP-1167 bytecode, no diamond facets');
  notes.push('logic is fixed in this contract — it cannot be swapped by a proxy upgrade (it may still self-destruct or have its own upgrade function)');
  return result;
}

// Live inspection: fetch the facts, then classify. `fetchImpl` is
// injectable so tests can run against a mock RPC.
export async function inspect(rpcUrl, address, block = 'latest', fetchImpl = fetch) {
  const code = await ethGetCode(rpcUrl, address, block, fetchImpl);
  const codeSize = isEmptyCode(code) ? 0 : (code.length - 2) / 2;

  const facts = { address, code, codeSize };

  if (codeSize === 0) return classify(facts);

  // EIP-1167 is visible from the bytecode alone — no more reads needed.
  if (isEip1167(code)) return classify(facts);

  // EIP-1967 + ZeppelinOS slots, read in parallel. EIP-1967 wins when
  // both standards are set; a slot only counts when it holds an address.
  const [implWord, adminWord, beaconWord, zosImplWord, zosAdminWord, zosBeaconWord] = await Promise.all([
    ethGetStorageAt(rpcUrl, address, IMPL_SLOT, block, fetchImpl),
    ethGetStorageAt(rpcUrl, address, ADMIN_SLOT, block, fetchImpl),
    ethGetStorageAt(rpcUrl, address, BEACON_SLOT, block, fetchImpl),
    ethGetStorageAt(rpcUrl, address, ZOS_IMPL_SLOT, block, fetchImpl),
    ethGetStorageAt(rpcUrl, address, ZOS_ADMIN_SLOT, block, fetchImpl),
    ethGetStorageAt(rpcUrl, address, ZOS_BEACON_SLOT, block, fetchImpl),
  ]);
  const eipImpl = addressFromWord(implWord);
  const zosImpl = addressFromWord(zosImplWord);
  const eipAdmin = addressFromWord(adminWord);
  const zosAdmin = addressFromWord(zosAdminWord);
  const eipBeacon = addressFromWord(beaconWord);
  const zosBeacon = addressFromWord(zosBeaconWord);
  facts.implSlot = eipImpl || zosImpl;
  facts.adminSlot = eipAdmin || zosAdmin;
  facts.beaconSlot = eipBeacon || zosBeacon;
  // The standard of the winning slot decides the verdict flavor. A
  // beacon proxy has no impl slot, so fall back to the beacon's flavor;
  // a plain contract has none of the three.
  facts.slotStandard = eipImpl || eipAdmin || eipBeacon
    ? 'EIP-1967'
    : (zosImpl || zosAdmin || zosBeacon ? 'ZeppelinOS' : null);

  if (facts.beaconSlot) {
    const beaconCode = await ethGetCode(rpcUrl, facts.beaconSlot, block, fetchImpl);
    facts.beaconCodeSize = isEmptyCode(beaconCode) ? 0 : (beaconCode.length - 2) / 2;
    if (facts.beaconCodeSize > 0) {
      const implCall = await ethCallSoft(rpcUrl, facts.beaconSlot, BEACON_IMPLEMENTATION, block, fetchImpl);
      facts.beaconImplementation = implCall ? addressAt(implCall, 0) : null;
    } else {
      facts.beaconImplementation = null;
    }
    return classify(facts);
  }

  if (facts.implSlot) {
    const implCode = await ethGetCode(rpcUrl, facts.implSlot, block, fetchImpl);
    facts.implCodeSize = isEmptyCode(implCode) ? 0 : (implCode.length - 2) / 2;
    if (facts.adminSlot) {
      const adminCode = await ethGetCode(rpcUrl, facts.adminSlot, block, fetchImpl);
      facts.adminCodeSize = isEmptyCode(adminCode) ? 0 : (adminCode.length - 2) / 2;
    } else if (facts.slotStandard === 'EIP-1967') {
      // No admin slot: is it UUPS? proxiableUUID() must return the
      // EIP-1967 implementation slot. (ZeppelinOS proxies never answer
      // proxiableUUID, so the call is skipped for them.)
      const uuid = await ethCallSoft(rpcUrl, facts.implSlot, PROXIABLE_UUID, block, fetchImpl);
      facts.proxiableUuidMatches = !!uuid && uuid.toLowerCase().slice(-64) === IMPL_SLOT.slice(2).toLowerCase();
    }
    return classify(facts);
  }

  // No EIP-1967 markers: last check is the Diamond loupe.
  const facetsCall = await ethCallSoft(rpcUrl, address, DIAMOND_FACETS, block, fetchImpl);
  if (facetsCall && facetsCall.length > 2) {
    // facets() returns an array of (address, bytes4[]) structs. The
    // second ABI word is the array length; >0 means facets exist.
    const count = Number(BigInt('0x' + facetsCall.slice(66, 130)));
    facts.facets = { count: Number.isFinite(count) ? count : 0 };
  } else {
    facts.facets = { count: 0 };
  }
  return classify(facts);
}
