export type Compat = {
  tokenParam: "max_tokens" | "max_completion_tokens";
  jsonMode: boolean;
  // Chưa có = không gửi. "low" = gửi reasoning_effort sau khi một câu trả lời bị cắt cụt; "rejected" = nhà cung cấp từ chối.
  reasoning?: "low" | "rejected";
};

type Model = { baseUrl: string; model: string; key: string };
type Runtime = {
  model: Model | null;
  compat: Compat;
  epoch: number;
  inflight: Set<AbortController>;
};
type RuntimeStore = { state: Runtime; tail: Promise<void> };
const globalStore = globalThis as typeof globalThis & { __gofindRuntime?: RuntimeStore };
const defaultCompat = (): Compat => ({ tokenParam: "max_tokens", jsonMode: true });

function store(): RuntimeStore {
  if (!globalStore.__gofindRuntime) {
    let model: Model | null = null;
    const state: Runtime = {
      get model() {
        return model;
      },
      set model(value: Model | null) {
        if (model?.baseUrl !== value?.baseUrl || model?.model !== value?.model) {
          state.compat = defaultCompat();
        }
        // Observe both whole-config replacement and in-place endpoint/model edits.
        model =
          value === null
            ? null
            : new Proxy(
                { ...value },
                {
                  set(target, property, next: unknown) {
                    if ((property === "baseUrl" || property === "model") && Reflect.get(target, property) !== next) {
                      state.compat = defaultCompat();
                    }
                    return Reflect.set(target, property, next);
                  },
                },
              );
      },
      compat: defaultCompat(),
      epoch: 0,
      inflight: new Set(),
    };
    globalStore.__gofindRuntime = { state, tail: Promise.resolve() };
  }
  return globalStore.__gofindRuntime;
}

export function rt(): Runtime {
  return store().state;
}

export class StaleEpochError extends Error {
  constructor() {
    super("Trạng thái đã được đặt lại.");
    this.name = "StaleEpochError";
  }
}

export function assertEpoch(e: number): void {
  if (e !== rt().epoch) throw new StaleEpochError();
}

export function withTurnLock<T>(fn: () => Promise<T>): Promise<T> {
  const holder = store();
  const epoch = holder.state.epoch;
  const result = holder.tail.then(() => {
    assertEpoch(epoch);
    return fn();
  });
  // A failed turn must release the queue too.
  holder.tail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function resetRuntimeForTest(): void {
  const state = rt();
  state.epoch++;
  for (const controller of state.inflight) controller.abort();
  state.inflight.clear();
  state.model = null;
  state.compat = defaultCompat();
}
