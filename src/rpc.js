// Minimal JSON-RPC client over fetch. No dependencies.
//
// All reads are plain POSTs; retries cover the 429/5xx behaviour public
// RPCs show under load. Every helper takes an injectable fetch so tests
// can run against a canned mock instead of the network.

export class RpcError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RpcError';
  }
}

async function postJson(rpcUrl, body, fetchImpl) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetchImpl(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
        lastError = new RpcError(`RPC HTTP ${res.status} from ${rpcUrl}`);
      } else if (!res.ok) {
        throw new RpcError(`RPC HTTP ${res.status} from ${rpcUrl}`);
      } else {
        return res.json();
      }
    } catch (e) {
      if (e instanceof RpcError && !/HTTP (429|5\d\d)/.test(e.message)) throw e;
      lastError = e;
    }
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
  throw lastError;
}

function unwrap(json, method) {
  if (json.error) throw new RpcError(`${method} failed: ${json.error.message}`);
  return json.result;
}

// One eth_call, returned as raw hex, or null when the call returns empty
// (no code at the target, or the function does not exist there). A call
// that reverts throws RpcError — callers that need "empty vs reverted"
// should use ethCallSoft instead.
export async function ethCall(rpcUrl, to, data, block = 'latest', fetchImpl = fetch) {
  const json = await postJson(rpcUrl, {
    jsonrpc: '2.0', id: 1, method: 'eth_call',
    params: [{ to, data }, block],
  }, fetchImpl);
  const result = unwrap(json, 'eth_call');
  if (result === '0x' || result == null) return null;
  return result;
}

// Like ethCall, but a reverting call returns null instead of throwing.
// Used for feature probes (proxiableUUID, facets, implementation) where
// "this function does not exist here" is a meaningful answer, not an error.
export async function ethCallSoft(rpcUrl, to, data, block = 'latest', fetchImpl = fetch) {
  try {
    return await ethCall(rpcUrl, to, data, block, fetchImpl);
  } catch (e) {
    if (e instanceof RpcError && /failed:/.test(e.message)) return null;
    throw e;
  }
}

export async function ethGetCode(rpcUrl, address, block = 'latest', fetchImpl = fetch) {
  const json = await postJson(rpcUrl, {
    jsonrpc: '2.0', id: 1, method: 'eth_getCode',
    params: [address, block],
  }, fetchImpl);
  return unwrap(json, 'eth_getCode');
}

export async function ethGetStorageAt(rpcUrl, address, slot, block = 'latest', fetchImpl = fetch) {
  const json = await postJson(rpcUrl, {
    jsonrpc: '2.0', id: 1, method: 'eth_getStorageAt',
    params: [address, slot, block],
  }, fetchImpl);
  return unwrap(json, 'eth_getStorageAt');
}

export async function ethBlockNumber(rpcUrl, fetchImpl = fetch) {
  const json = await postJson(rpcUrl, {
    jsonrpc: '2.0', id: 1, method: 'eth_blockNumber',
    params: [],
  }, fetchImpl);
  return BigInt(unwrap(json, 'eth_blockNumber'));
}

// --- decoding helpers (all values are big-endian 32-byte words) ---

export function wordAt(hex, index) {
  const body = hex.slice(2);
  return '0x' + body.slice(index * 64, index * 64 + 64);
}

export function uintAt(hex, index) {
  return BigInt(wordAt(hex, index));
}

export function addressAt(hex, index) {
  return '0x' + wordAt(hex, index).slice(-40);
}

// An address stored in a 32-byte storage word: the low 20 bytes.
export function addressFromWord(word) {
  if (!word || word === '0x' + '00'.repeat(32)) return null;
  return '0x' + word.slice(-40);
}

export function isEmptyCode(code) {
  return !code || code === '0x' || code === '0x0';
}

export function normalizeAddress(address) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new RpcError(`not an address: ${address}`);
  }
  return address.toLowerCase();
}
