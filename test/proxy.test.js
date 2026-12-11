// Tests for proxy detection. Every scenario runs against a local mock
// JSON-RPC server — no network, no live chain — so the suite is fast and
// deterministic. Live-chain behaviour is covered by the examples/ runs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { inspect, classify, minimalProxyImplementation, IMPL_SLOT, ADMIN_SLOT, BEACON_SLOT, ZOS_IMPL_SLOT, ZOS_ADMIN_SLOT, ZOS_BEACON_SLOT } from '../src/proxy.js';

const ZERO_WORD = '0x' + '00'.repeat(32);
const IMPL = '0x1111111111111111111111111111111111111111';
const ADMIN_EOA = '0x2222222222222222222222222222222222222222';
const ADMIN_CONTRACT = '0x3333333333333333333333333333333333333333';
const BEACON = '0x4444444444444444444444444444444444444444';
const TARGET = '0x5555555555555555555555555555555555555555';
const SOME_CODE = '0x608060405234801561001057600080fd5b50';

function padAddr(addr) {
  return '0x' + '00'.repeat(12) + addr.slice(2).toLowerCase();
}

function word(n) {
  return '0x' + BigInt(n).toString(16).padStart(64, '0');
}

// Build a mock RPC from a handler: (method, params) => { result } or
// { error } or undefined (→ null result). Returns { url, close }.
function mockRpc(handler) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const payload = JSON.parse(body);
      const answer = handler(payload.method, payload.params);
      const out = answer && 'error' in answer
        ? { jsonrpc: '2.0', id: payload.id, error: answer.error }
        : { jsonrpc: '2.0', id: payload.id, result: answer ? answer.result : null };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}`, close: () => server.close() });
    });
  });
}

// Default state: a plain contract with no proxy markers.
function baseState(overrides = {}) {
  const state = {
    code: { [TARGET]: SOME_CODE },
    slots: {},
    calls: {},
    ...overrides,
  };
  state.slots[TARGET] = {
    [IMPL_SLOT]: ZERO_WORD,
    [ADMIN_SLOT]: ZERO_WORD,
    [BEACON_SLOT]: ZERO_WORD,
    [ZOS_IMPL_SLOT]: ZERO_WORD,
    [ZOS_ADMIN_SLOT]: ZERO_WORD,
    [ZOS_BEACON_SLOT]: ZERO_WORD,
    ...(overrides.slots?.[TARGET] || {}),
  };
  state.calls[TARGET] = {
    '0x7a0ed627': '0x' + word(32).slice(2) + word(0).slice(2), // facets() → empty
    ...(overrides.calls?.[TARGET] || {}),
  };
  return state;
}

function rpcFromState(state) {
  return mockRpc((method, params) => {
    if (method === 'eth_getCode') {
      const code = state.code[params[0].toLowerCase()];
      return { result: code ?? '0x' };
    }
    if (method === 'eth_getStorageAt') {
      const addr = params[0].toLowerCase();
      const slot = params[1].toLowerCase();
      return { result: state.slots[addr]?.[slot] ?? ZERO_WORD };
    }
    if (method === 'eth_call') {
      const addr = params[0].to.toLowerCase();
      const data = params[0].data.toLowerCase();
      const hit = state.calls[addr]?.[data];
      if (hit === 'REVERT') return { error: { code: -32000, message: 'execution reverted' } };
      if (hit) return { result: hit };
      return { error: { code: -32000, message: 'execution reverted' } };
    }
    return { error: { code: -32601, message: 'method not found' } };
  });
}

test('EIP-7702 delegation: 0xef0100 code → DELEGATED_EOA', async () => {
  const code = '0xef0100' + IMPL.slice(2);
  const { url, close } = await rpcFromState(baseState({ code: { [TARGET]: code } }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'DELEGATED_EOA');
    assert.equal(r.implementation, IMPL.toLowerCase());
    assert.equal(r.upgradeable, false);
  } finally { close(); }
});

test('EOA: no code → NOT_A_CONTRACT', async () => {
  const { url, close } = await rpcFromState(baseState({ code: { [TARGET]: '0x' } }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'NOT_A_CONTRACT');
    assert.equal(r.upgradeable, false);
  } finally { close(); }
});

test('plain contract: no slots, no facets → NOT_A_PROXY', async () => {
  const { url, close } = await rpcFromState(baseState());
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'NOT_A_PROXY');
    assert.equal(r.proxyType, 'none');
    assert.equal(r.upgradeable, false);
  } finally { close(); }
});

test('transparent proxy: impl + EOA admin → TRANSPARENT with EOA warning', async () => {
  const { url, close } = await rpcFromState(baseState({
    code: { [TARGET]: SOME_CODE, [IMPL]: SOME_CODE },
    slots: { [TARGET]: { [IMPL_SLOT]: padAddr(IMPL), [ADMIN_SLOT]: padAddr(ADMIN_EOA) } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'TRANSPARENT');
    assert.equal(r.implementation, IMPL.toLowerCase());
    assert.equal(r.admin, ADMIN_EOA.toLowerCase());
    assert.equal(r.adminIsContract, false);
    assert.equal(r.upgradeable, true);
    assert.match(r.notes.join(' '), /single private key/);
  } finally { close(); }
});

test('transparent proxy with contract admin → adminIsContract true', async () => {
  const { url, close } = await rpcFromState(baseState({
    code: { [TARGET]: SOME_CODE, [IMPL]: SOME_CODE, [ADMIN_CONTRACT]: SOME_CODE },
    slots: { [TARGET]: { [IMPL_SLOT]: padAddr(IMPL), [ADMIN_SLOT]: padAddr(ADMIN_CONTRACT) } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'TRANSPARENT');
    assert.equal(r.adminIsContract, true);
    assert.match(r.notes.join(' '), /ProxyAdmin/);
  } finally { close(); }
});

test('UUPS: impl slot, no admin, proxiableUUID matches → UUPS', async () => {
  const { url, close } = await rpcFromState(baseState({
    code: { [TARGET]: SOME_CODE, [IMPL]: SOME_CODE },
    slots: { [TARGET]: { [IMPL_SLOT]: padAddr(IMPL) } },
    calls: { [IMPL]: { '0x52d1902d': IMPL_SLOT } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'UUPS');
    assert.equal(r.upgradeable, true);
  } finally { close(); }
});

test('generic EIP-1967: impl slot, no admin, UUID reverts → GENERIC_1967', async () => {
  const { url, close } = await rpcFromState(baseState({
    code: { [TARGET]: SOME_CODE, [IMPL]: SOME_CODE },
    slots: { [TARGET]: { [IMPL_SLOT]: padAddr(IMPL) } },
    calls: { [IMPL]: { '0x52d1902d': 'REVERT' } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'GENERIC_1967');
    assert.equal(r.upgradeable, true);
  } finally { close(); }
});

test('beacon proxy: beacon slot resolves implementation() → BEACON', async () => {
  const { url, close } = await rpcFromState(baseState({
    code: { [TARGET]: SOME_CODE, [BEACON]: SOME_CODE },
    slots: { [TARGET]: { [BEACON_SLOT]: padAddr(BEACON) } },
    calls: { [BEACON]: { '0x5c60da1b': padAddr(IMPL) } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'BEACON');
    assert.equal(r.beacon, BEACON.toLowerCase());
    assert.equal(r.implementation, IMPL.toLowerCase());
    assert.equal(r.upgradeable, true);
  } finally { close(); }
});

test('beacon proxy with dead beacon → BEACON with warning', async () => {
  const { url, close } = await rpcFromState(baseState({
    code: { [TARGET]: SOME_CODE },
    slots: { [TARGET]: { [BEACON_SLOT]: padAddr(BEACON) } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'BEACON');
    assert.equal(r.implementation, null);
    assert.match(r.notes.join(' '), /no code/);
  } finally { close(); }
});

test('EIP-1167 minimal proxy: bytecode embeds impl → MINIMAL_PROXY', async () => {
  const clone = '0x363d3d373d3d3d363d73' + IMPL.slice(2) + '5af43d82803e903d91602b57fd5bf3';
  const { url, close } = await rpcFromState(baseState({ code: { [TARGET]: clone } }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'MINIMAL_PROXY');
    assert.equal(r.implementation, IMPL.toLowerCase());
    assert.equal(r.upgradeable, false);
  } finally { close(); }
});

test('diamond: facets() returns 2 facets → DIAMOND', async () => {
  const facetsReturn = '0x' + word(32).slice(2) + word(2).slice(2) + '00'.repeat(128);
  const { url, close } = await rpcFromState(baseState({
    calls: { [TARGET]: { '0x7a0ed627': facetsReturn } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'DIAMOND');
    assert.equal(r.facets, 2);
    assert.equal(r.upgradeable, true);
  } finally { close(); }
});

test('ZeppelinOS proxy: impl + EOA admin → ZOS_TRANSPARENT with EOA warning', async () => {
  const { url, close } = await rpcFromState(baseState({
    code: { [TARGET]: SOME_CODE, [IMPL]: SOME_CODE },
    slots: { [TARGET]: { [ZOS_IMPL_SLOT]: padAddr(IMPL), [ZOS_ADMIN_SLOT]: padAddr(ADMIN_EOA) } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'ZOS_TRANSPARENT');
    assert.equal(r.slotStandard, 'ZeppelinOS');
    assert.equal(r.implementation, IMPL.toLowerCase());
    assert.equal(r.admin, ADMIN_EOA.toLowerCase());
    assert.equal(r.adminIsContract, false);
    assert.equal(r.upgradeable, true);
    assert.match(r.notes.join(' '), /single private key/);
    assert.match(r.notes.join(' '), /org\.zeppelinos\.proxy/);
  } finally { close(); }
});

test('ZeppelinOS proxy with contract admin → adminIsContract true', async () => {
  const { url, close } = await rpcFromState(baseState({
    code: { [TARGET]: SOME_CODE, [IMPL]: SOME_CODE, [ADMIN_CONTRACT]: SOME_CODE },
    slots: { [TARGET]: { [ZOS_IMPL_SLOT]: padAddr(IMPL), [ZOS_ADMIN_SLOT]: padAddr(ADMIN_CONTRACT) } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'ZOS_TRANSPARENT');
    assert.equal(r.adminIsContract, true);
  } finally { close(); }
});

test('ZeppelinOS impl only, no admin → ZOS_PROXY', async () => {
  const { url, close } = await rpcFromState(baseState({
    code: { [TARGET]: SOME_CODE, [IMPL]: SOME_CODE },
    slots: { [TARGET]: { [ZOS_IMPL_SLOT]: padAddr(IMPL) } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'ZOS_PROXY');
    assert.equal(r.slotStandard, 'ZeppelinOS');
    assert.equal(r.upgradeable, true);
  } finally { close(); }
});

test('ZeppelinOS beacon proxy → BEACON with ZeppelinOS proxyType', async () => {
  const { url, close } = await rpcFromState(baseState({
    code: { [TARGET]: SOME_CODE, [BEACON]: SOME_CODE },
    slots: { [TARGET]: { [ZOS_BEACON_SLOT]: padAddr(BEACON) } },
    calls: { [BEACON]: { '0x5c60da1b': padAddr(IMPL) } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'BEACON');
    assert.equal(r.proxyType, 'ZeppelinOS Beacon proxy');
    assert.equal(r.beacon, BEACON.toLowerCase());
    assert.equal(r.implementation, IMPL.toLowerCase());
    assert.equal(r.upgradeable, true);
  } finally { close(); }
});

test('EIP-1967 wins when both slot standards are set', async () => {
  const OTHER_IMPL = '0x6666666666666666666666666666666666666666';
  const { url, close } = await rpcFromState(baseState({
    code: { [TARGET]: SOME_CODE, [IMPL]: SOME_CODE, [OTHER_IMPL]: SOME_CODE },
    slots: { [TARGET]: {
      [IMPL_SLOT]: padAddr(IMPL),
      [ADMIN_SLOT]: padAddr(ADMIN_EOA),
      [ZOS_IMPL_SLOT]: padAddr(OTHER_IMPL),
      [ZOS_ADMIN_SLOT]: padAddr(ADMIN_CONTRACT),
    } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'TRANSPARENT');
    assert.equal(r.slotStandard, 'EIP-1967');
    assert.equal(r.implementation, IMPL.toLowerCase());
    assert.equal(r.admin, ADMIN_EOA.toLowerCase());
  } finally { close(); }
});

test('broken proxy: impl slot points at empty code → BROKEN', async () => {
  const { url, close } = await rpcFromState(baseState({
    slots: { [TARGET]: { [IMPL_SLOT]: padAddr(IMPL) } },
  }));
  try {
    const r = await inspect(url, TARGET);
    assert.equal(r.verdict, 'BROKEN');
    assert.match(r.notes.join(' '), /NO code/);
  } finally { close(); }
});

// --- pure-function unit tests ---

test('minimalProxyImplementation: valid clone, wrong prefix, wrong length', () => {
  const good = '0x363d3d373d3d3d363d73' + IMPL.slice(2) + '5af43d82803e903d91602b57fd5bf3';
  assert.equal(minimalProxyImplementation(good), IMPL.toLowerCase());
  assert.equal(minimalProxyImplementation(SOME_CODE), null);
  assert.equal(minimalProxyImplementation(good + '00'), null); // wrong length
  assert.equal(minimalProxyImplementation('0x'), null);
});

test('classify: UUPS facts without live reads', () => {
  const r = classify({
    address: TARGET, code: SOME_CODE, codeSize: 10,
    implSlot: IMPL.toLowerCase(), adminSlot: null, beaconSlot: null,
    implCodeSize: 10, proxiableUuidMatches: true,
  });
  assert.equal(r.verdict, 'UUPS');
});
