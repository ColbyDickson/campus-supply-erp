export const sharedRealtimeTables = Object.freeze([
  'stock',
  'sales',
  'movements',
  'sales_orders',
  'purchase_orders',
  'purchase_receipts',
]);

const fallbackStatuses = new Set(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED']);

export function subscribeToSharedWorkspace(client, { onChange = () => {}, onStatus = () => {} } = {}) {
  let channel;
  try {
    channel = client.channel('shared-workspace');
    for (const table of sharedRealtimeTables) {
      channel = channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => onChange(table));
    }
    channel.subscribe(status => {
      if (status === 'SUBSCRIBED') onStatus('realtime');
      else if (fallbackStatuses.has(status)) onStatus('fallback');
    });
  } catch {
    onStatus('fallback');
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (channel) client.removeChannel(channel);
    onStatus('offline');
  };
}
