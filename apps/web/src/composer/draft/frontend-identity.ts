import { randomId } from "../../platform/random-id";

const storageKey = "goldfinch:frontend";
const lockPrefix = "goldfinch:frontend:";

type DraftLocks = {
  request(
    name: string,
    options: { ifAvailable: true },
    callback: (lock: Lock | null) => Promise<void>,
  ): Promise<void>;
};

type FrontendIdentity = {
  id: string;
  restorable: boolean;
  warning?: string;
  release: () => void;
};

async function tryClaim(locks: DraftLocks, id: string) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const acquired = new Promise<boolean>((resolve, reject) => {
    void locks
      .request(`${lockPrefix}${id}`, { ifAvailable: true }, async (lock) => {
        resolve(Boolean(lock));
        if (lock) await held;
      })
      .catch(reject);
  });
  return (await acquired) ? release : undefined;
}

export async function claimFrontendIdentity(
  storage: Storage,
  locks: DraftLocks | undefined,
  makeId = randomId,
): Promise<FrontendIdentity> {
  if (!locks) return { id: makeId(), restorable: false, release() {} };

  let candidate: string;
  try {
    candidate = storage.getItem(storageKey) || makeId();
  } catch (error) {
    return {
      id: makeId(),
      restorable: false,
      warning: `Cannot restore this frontend's identity: ${error instanceof Error ? error.message : String(error)}`,
      release() {},
    };
  }

  for (let attempt = 0; attempt < 10; attempt++) {
    let release: (() => void) | undefined;
    try {
      release = await tryClaim(locks, candidate);
    } catch (error) {
      return {
        id: makeId(),
        restorable: false,
        warning: `Cannot coordinate this frontend's identity: ${error instanceof Error ? error.message : String(error)}`,
        release() {},
      };
    }
    if (!release) {
      candidate = makeId();
      continue;
    }
    try {
      storage.setItem(storageKey, candidate);
      return { id: candidate, restorable: true, release };
    } catch (error) {
      return {
        id: candidate,
        restorable: false,
        warning: `Cannot save this frontend's identity: ${error instanceof Error ? error.message : String(error)}`,
        release,
      };
    }
  }
  throw new Error("Cannot obtain a unique frontend identity.");
}
