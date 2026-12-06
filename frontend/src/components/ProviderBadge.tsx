import { providerShortLabel } from "../lib/providers";

export function ProviderBadge({ id }: { id: string | null | undefined }) {
  if (!id) return null;
  return (
    <span className="tag tag-provider" title={`사용한 AI: ${providerShortLabel(id)}`}>
      {providerShortLabel(id)}
    </span>
  );
}
