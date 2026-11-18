import { randomUUID } from "node:crypto";

const timeout = 30_000;

type Lease = { id: string; expires: number; pending: number; closed: boolean };

export function createController(onClosed?: (id: string) => void) {
  const leases = new Map<string, Lease>();

  function close(lease: Lease) {
    if (lease.closed) return;
    lease.closed = true;
    onClosed?.(lease.id);
  }

  function expire(now: number) {
    for (const lease of leases.values()) {
      if (now >= lease.expires) close(lease);
      if (lease.closed && lease.pending === 0) leases.delete(lease.id);
    }
  }

  return {
    count(now: number) {
      expire(now);
      return [...leases.values()].filter((lease) => !lease.closed).length;
    },
    revokeAll() {
      for (const lease of leases.values()) {
        close(lease);
        if (lease.pending === 0) leases.delete(lease.id);
      }
    },
    acquire(now: number) {
      expire(now);
      const lease = { id: randomUUID(), expires: now + timeout, pending: 0, closed: false };
      leases.set(lease.id, lease);
      return lease.id;
    },
    heartbeat(id: string, now: number) {
      expire(now);
      const lease = leases.get(id);
      if (!lease || lease.closed) return false;
      lease.expires = now + timeout;
      return true;
    },
    owns(id: string, now: number) {
      expire(now);
      const lease = leases.get(id);
      return Boolean(lease && !lease.closed);
    },
    begin(id: string, now: number) {
      expire(now);
      const lease = leases.get(id);
      if (!lease || lease.closed) return undefined;
      lease.pending++;
      let finished = false;
      return () => {
        if (finished) return;
        finished = true;
        lease.pending--;
        if (lease.closed && lease.pending === 0) leases.delete(lease.id);
      };
    },
    release(id: string, now: number) {
      expire(now);
      const lease = leases.get(id);
      if (!lease || lease.closed) return false;
      close(lease);
      if (lease.pending === 0) leases.delete(lease.id);
      return true;
    },
  };
}
