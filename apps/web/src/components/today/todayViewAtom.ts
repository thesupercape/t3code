import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../../connection/runtime";

const TODAY_SUBSCRIPTION_IDLE_TTL_MS = 5 * 60_000;

export const todayViewAtomFamily = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: "today",
    tag: WS_METHODS.todayView,
    idleTtlMs: TODAY_SUBSCRIPTION_IDLE_TTL_MS,
  },
);
