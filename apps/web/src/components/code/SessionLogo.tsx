import type { SessionApp } from "@agenteschat/client";
import { Icon, ProviderLogo } from "@agenteschat/ui";
import { ConnectorIcon, hasOwnMark } from "@/components/ConnectorIcon";

/** A session's app beside a line of words: the logo of one we know, else the picture its server gave. */
export function SessionLogo({ app, label }: { app: SessionApp; label?: string }) {
  if (app.id) return <ProviderLogo id={app.id} size="xs" {...(label && { label })} />;
  return (
    <>
      {hasOwnMark(null, app.icon) ? (
        <ConnectorIcon def={null} label={app.name} image={app.icon} size="line" />
      ) : (
        <Icon name="code" size={14} tone="muted" />
      )}
      {label && <span className="ac-visually-hidden">{label}</span>}
    </>
  );
}
