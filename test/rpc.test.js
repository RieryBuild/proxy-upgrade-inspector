import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressFromWord, addressAt, wordAt, isEmptyCode, normalizeAddress } from '../src/rpc.js';
import { resolveChain, CHAINS } from '../src/chains.js';

test('addressFromWord: zero word → null, padded address → address', () => {
  assert.equal(addressFromWord('0x' + '00'.repeat(32)), null);
  assert.equal(addressFromWord('0x' + '00'.repeat(12) + '55d398326f99059ff775485246999027b3197955'),
    '0x55d398326f99059ff775485246999027b3197955');
});

test('wordAt / addressAt decode ABI words', () => {
  const ret = '0x' + '00'.repeat(12) + '55d398326f99059ff775485246999027b3197955';
  assert.equal(addressAt(ret, 0), '0x55d398326f99059ff775485246999027b3197955');
  assert.equal(wordAt(ret, 0), ret);
});

test('isEmptyCode', () => {
  assert.equal(isEmptyCode('0x'), true);
  assert.equal(isEmptyCode(null), true);
  assert.equal(isEmptyCode('0x6000'), false);
});

test('normalizeAddress rejects bad input, lowercases good input', () => {
  assert.equal(normalizeAddress('0x55D398326F99059FF775485246999027B3197955'),
    '0x55d398326f99059ff775485246999027b3197955');
  assert.throws(() => normalizeAddress('not-an-address'), /not an address/);
  assert.throws(() => normalizeAddress('0x1234'), /not an address/);
});

test('resolveChain: known chains, unknown chain error, --rpc override', () => {
  assert.equal(resolveChain('bsc').rpc, CHAINS.bsc.rpc);
  assert.equal(resolveChain('ethereum').chainId, 1);
  assert.throws(() => resolveChain('solana'), /unknown chain/);
  const custom = resolveChain('solana', 'https://example.invalid/rpc');
  assert.equal(custom.rpc, 'https://example.invalid/rpc');
  assert.equal(custom.key, 'custom');
});
