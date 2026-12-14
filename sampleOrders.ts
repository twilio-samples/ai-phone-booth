// Orders placed while the booth is in sample mode. They live only in process
// memory: nothing is sent to Mixologist and nothing is saved to Sync, so they
// are gone after a restart.

export interface SampleOrder {
  item: string;
  modifiers: string[];
  placedAt: string; // ISO timestamp
  callSid: string;
}

const orders: SampleOrder[] = [];

/** Appends an order and returns its number: its array index plus 1 (orders[n - 1] is order n). */
export function recordSampleOrder(order: Omit<SampleOrder, "placedAt">): number {
  const index = orders.push({ ...order, placedAt: new Date().toISOString() }) - 1;
  return index + 1;
}

export function sampleOrders(): readonly SampleOrder[] {
  return orders;
}

/** For tests and the offline demo. */
export function resetSampleOrders(): void {
  orders.length = 0;
}
