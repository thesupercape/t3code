import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";

const KEY = "t3code:thread-details-developer-tools";

/** Off by default: the chat's side card shows the client list, and git, scripts and branches stay out. */
export function useDeveloperDetails() {
  return useLocalStorage(KEY, false, Schema.Boolean);
}
