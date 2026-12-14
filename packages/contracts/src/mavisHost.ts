/** Single source of truth for Christine's Mac (Mavis) on Tailscale and local mDNS. */
export const MAVIS_TAILSCALE_HOST = "mavis.taila26515.ts.net";
export const MAVIS_T3_ORIGIN = `https://${MAVIS_TAILSCALE_HOST}:3774`;
export const MAVIS_CONNECT_ORIGIN = `https://${MAVIS_TAILSCALE_HOST}:3463`;
export const MAVIS_LOCAL_HOSTNAMES: ReadonlySet<string> = new Set([
  "mavis.local",
  "elora.local",
  "elora-mavis.local",
]);

export function isMavisLocalHostname(hostname: string): boolean {
  return MAVIS_LOCAL_HOSTNAMES.has(hostname.trim().toLowerCase());
}
