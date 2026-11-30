import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sharedRealtimeTables, subscribeToSharedWorkspace } from '../src/sync.js';

function fakeClient() {
  const registrations = [];
  let handler;
  const channel = {
    on(type, filter, callback) { registrations.push({type, filter, callback}); return this; },
    subscribe(callback) { handler = callback; return this; },
    emit(status) { handler(status); },
  };
  return {
    registrations, channel,
    client: { channel: name => { assert.equal(name, 'shared-workspace'); return channel; }, removeChannel: value => { assert.equal(value, channel); } },
  };
}

test('shared realtime watches records that feed inventory, reports, orders and purchasing', () => {
  const fake = fakeClient();
  const changed = [];
  const stop = subscribeToSharedWorkspace(fake.client, { onChange: table => changed.push(table) });
  assert.deepEqual(fake.registrations.map(row => row.filter.table), sharedRealtimeTables);
  for (const row of fake.registrations) row.callback();
  assert.deepEqual(changed, [...sharedRealtimeTables]);
  stop();
});

test('shared realtime reports live, fallback and offline connection states', () => {
  const fake = fakeClient();
  const states = [];
  const stop = subscribeToSharedWorkspace(fake.client, { onStatus: state => states.push(state) });
  fake.channel.emit('SUBSCRIBED');
  fake.channel.emit('CHANNEL_ERROR');
  fake.channel.emit('TIMED_OUT');
  stop(); stop();
  assert.deepEqual(states, ['realtime', 'fallback', 'fallback', 'offline']);
});

test('a realtime setup failure leaves the caller in polling fallback mode', () => {
  const states = [];
  const stop = subscribeToSharedWorkspace({ channel() { throw new Error('unavailable'); } }, { onStatus: state => states.push(state) });
  assert.deepEqual(states, ['fallback']);
  stop();
  assert.deepEqual(states, ['fallback', 'offline']);
});
