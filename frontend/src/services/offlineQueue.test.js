import { describe, it, expect, beforeEach } from 'vitest';
import { enqueueIntent, listIntents, updateIntent, removeIntent } from './offlineQueue';

describe('offline intent queue', () => {
  beforeEach(async () => { for (const row of await listIntents()) await removeIntent(row.id); });
  it('persists a queued intent with its id and nonce', async () => {
    const row = await enqueueIntent({ id: 'test-1', nonce: 'nonce-1', type: 'payment' });
    expect(row.status).toBe('queued');
    expect((await listIntents())[0].nonce).toBe('nonce-1');
  });
  it('updates status without dropping intent identity', async () => {
    await enqueueIntent({ id: 'test-2', nonce: 'nonce-2', type: 'payment' });
    const row = await updateIntent('test-2', { status: 'submitted', signature: 'sig' });
    expect(row.status).toBe('submitted');
    expect(row.nonce).toBe('nonce-2');
  });
});
