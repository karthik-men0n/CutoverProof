import { EventEmitter } from "node:events";
import type { ClusterFeatures, ExecutionMode, VerificationDiffCode, VerdictStatus } from "./types";

export interface ShadowArmReceipt {
  readonly stage: "fast" | "auto";
  readonly servedModel?: string;
  readonly status: VerdictStatus | "UNAVAILABLE";
  readonly codes: readonly VerificationDiffCode[];
  readonly features?: ClusterFeatures;
}
export interface ShadowReceipt {
  readonly id: number;
  readonly requestId?: string;
  readonly receivedAt: string;
  readonly executionMode: Extract<ExecutionMode, "LIVE">;
  readonly baselineServedModel?: string;
  readonly arms: readonly ShadowArmReceipt[];
}

export class ShadowStore {
  private readonly emitter = new EventEmitter();
  private readonly ring: (ShadowReceipt | undefined)[] = Array.from({ length: 100 });
  private cursor = 0;
  private subscriberCount = 0;
  push(input: Omit<ShadowReceipt, "id">) {
    const id = ++this.cursor;
    const event = { ...input, id };
    this.ring[(id - 1) % this.ring.length] = event;
    this.emitter.emit("receipt", event);
    return event;
  }
  recent(after = 0): ShadowReceipt[] {
    return this.ring.filter((item): item is ShadowReceipt => !!item && item.id > after).sort((a, b) => a.id - b.id);
  }
  subscribe(listener: (event: ShadowReceipt) => void): (() => void) | undefined {
    if (this.subscriberCount >= 10) return undefined;
    this.subscriberCount++;
    this.emitter.on("receipt", listener);
    return () => {
      if (this.emitter.listeners("receipt").includes(listener)) {
        this.emitter.off("receipt", listener);
        this.subscriberCount--;
      }
    };
  }
}

const state = globalThis as typeof globalThis & { cutoverShadowStore?: ShadowStore };
export const shadowStore = state.cutoverShadowStore ??= new ShadowStore();
