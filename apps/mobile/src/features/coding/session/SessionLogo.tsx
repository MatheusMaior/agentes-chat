import type { SessionApp } from "@agenteschat/client";
import { Icon, ProviderLogo } from "@/ui";
import { ConnectorIcon } from "../../connectors/ConnectorIcon";

/** A session's app beside a line of words (the web's `SessionLogo`). */
export function SessionLogo({ app, label }: { app: SessionApp; label?: string }) {
  if (app.id) return <ProviderLogo id={app.id} size="xs" {...(label && { label })} />;
  if (app.icon) return <ConnectorIcon def={null} label={app.name} image={app.icon} size={14} bare />;
  return <Icon name="code" size={14} />;
}
