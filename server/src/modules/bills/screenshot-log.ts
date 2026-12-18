// Only aggregate counters and fixed status messages. Never pass an OCR payload or error object.
interface BillEvent {
  batch: string;
  page?: number;
  width?: number;
  height?: number;
  format?: string;
  bytes?: number;
  engine?: string;
  reason?: string;
  elapsedMs?: number;
  expected?: number;
  first?: number;
  retry?: number;
  accepted?: boolean;
  unmatched?: number;
  preview?: number;
  submitted?: number;
  added?: number;
  duplicates?: number;
  status: string;
}

const history: { owner: number; event: BillEvent & { time: string } }[] = [];

export function recordBillEvent(owner: number, data: BillEvent) {
  const event = { ...data, time: new Date().toISOString() };
  history.unshift({ owner, event });
  history.length = Math.min(history.length, 200);
  console.info('[bill-ocr]', JSON.stringify(event));
}

export function recentBillEvents(owner: number) {
  return history.filter(item => item.owner === owner).slice(0, 50).map(item => item.event);
}
