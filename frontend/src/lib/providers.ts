import type { ProviderId, ProviderStatus } from "../api/types";

/** Short labels used for badges when the backend's long label is too wide. */
const SHORT_LABELS: Record<string, string> = {
  mock: "Mock",
  claude_cli: "Claude CLI",
  codex_cli: "Codex CLI",
  gemini_cli: "Gemini / AGY CLI",
  herdr_bridge: "Herdr 브리지",
  http_api: "HTTP API",
};

export function providerShortLabel(id: string | null | undefined): string {
  if (!id) return "알 수 없음";
  return SHORT_LABELS[id] ?? id;
}

export function providerLabel(id: string, providers: ProviderStatus[] | undefined): string {
  return providers?.find((p) => p.id === id)?.label ?? providerShortLabel(id);
}

/** A provider is selectable when health says it is available, or when health is unknown. */
export function isProviderSelectable(id: ProviderId, providers: ProviderStatus[] | undefined): boolean {
  if (!providers || providers.length === 0) return true;
  const p = providers.find((x) => x.id === id);
  return p ? p.available : id === "mock";
}

/**
 * Personal AI provider is selectable when the central server reports it, or when the
 * paired Local PC Bridge offers it (contract §8: the turn then runs on this PC).
 */
export function isPersonalProviderSelectable(
  id: ProviderId,
  serverProviders: ProviderStatus[] | undefined,
  bridgeProviders: ProviderStatus[],
): boolean {
  if (bridgeProviders.some((p) => p.id === id && p.available)) return true;
  return isProviderSelectable(id, serverProviders);
}
