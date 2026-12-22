/**
 * Persistent Offline Outbox Queue
 * Queues outgoing socket messages when offline and automatically flushes on reconnect.
 */

const OUTBOX_PREFIX = "trackon_offline_outbox_v1_";

function getOutboxKey() {
  const uid =
    typeof window !== "undefined" ? window.localStorage.getItem("user_id") || "anon" : "anon";
  return `${OUTBOX_PREFIX}${uid}`;
}

function readQueue() {
  try {
    const raw = window.localStorage.getItem(getOutboxKey());
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue(items) {
  try {
    const truncated = items.slice(-100);
    window.localStorage.setItem(getOutboxKey(), JSON.stringify(truncated));
    window.dispatchEvent(new CustomEvent("offline_outbox_updated", { detail: { count: truncated.length } }));
  } catch {
    // Storage quota full
  }
}

export function getOutboxCount() {
  return readQueue().length;
}

export function getOutboxItems() {
  return readQueue();
}

export function enqueueOutboxEvent(eventName, payload) {
  const queue = readQueue();
  queue.push({
    id: `outbox_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    eventName,
    payload,
    queuedAt: Date.now(),
    attempts: 0,
  });
  writeQueue(queue);
}

export function flushOutbox(socket) {
  if (!socket || !socket.connected) return 0;
  const queue = readQueue();
  if (queue.length === 0) return 0;
  const remaining = [];
  let sent = 0;

  queue.forEach((item) => {
    try {
      socket.emit(item.eventName, item.payload);
      sent += 1;
    } catch {
      if ((item.attempts || 0) < 5) {
        remaining.push({ ...item, attempts: (item.attempts || 0) + 1 });
      }
    }
  });

  writeQueue(remaining);
  return sent;
}

export function clearOutbox() {
  writeQueue([]);
}
