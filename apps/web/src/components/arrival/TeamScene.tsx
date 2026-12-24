import { sceneTeam } from "@agenteschat/client/lib/right-hand";
import { cx, DAWN_MS, type Expression, PixelSky, teamGround, teamSky, useDawn } from "@agenteschat/ui";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import "./arrival.css";

// The onboarding's AI step takes it from here.
export { sceneTeam };

/*
 * The team on a pixel sky (ADR 0160): the agents the person has, standing under a sky that is night while they have
 * no AI and day once they think. Decorative, as every sky is: what it says is said in words beside it.
 */

export { DAWN_MS, teamSky, useDawn };

export interface SceneAgent {
  id: string;
  name: string;
  /** A face drawn from this look alone, with no workspace to look the agent up in (the consent page). */
  appearance?: unknown;
}

/**
 * `agents` (at most four, the one that leads drawn larger) under the sky. `asleep`: every one sleeps; else they are
 * up, `writing` or making `expression`. `children` stand beside them (a plan's mark, an envelope).
 */
export function TeamScene({
  agents,
  lead,
  day = 1,
  asleep = false,
  writing = false,
  expression,
  className,
  children,
}: {
  agents: readonly SceneAgent[];
  /** The agent drawn larger (the right hand); none: the first. */
  lead?: string;
  day?: number;
  asleep?: boolean;
  writing?: boolean;
  expression?: Expression;
  className?: string;
  children?: ReactNode;
}) {
  const options = useMemo(() => teamSky(day), [day]);
  const first = lead ?? agents[0]?.id;
  return (
    <div className={cx("team-scene", className)} aria-hidden="true">
      <PixelSky options={options} />
      <div className="team-scene__row">
        <div className="team-scene__cast" data-awake={asleep ? undefined : ""}>
          {agents.map((a, i) => (
            <span
              key={a.id}
              className="team-scene__agent"
              data-lead={a.id === first ? "" : undefined}
              style={{ "--i": i } as CSSProperties}
            >
              <AgentAvatar
                agentId={a.appearance ? undefined : a.id}
                agent={a.appearance ? { appearance: a.appearance } : undefined}
                name={a.name}
                size="lg"
                framed={false}
                ground={teamGround(day)}
                state={asleep ? "sleeping" : writing ? "writing" : "idle"}
                expression={asleep || writing ? undefined : expression}
              />
            </span>
          ))}
        </div>
        {children}
      </div>
    </div>
  );
}

/** Pixels between two things on the sky, `--n` counted from the AI's side so the walk goes toward the team. */
export function Trail({ from, state }: { from: number; state: "walk" | "done" | "failed" | undefined }) {
  return (
    <span className="team-scene__trail" data-state={state}>
      {[4, 3, 2, 1, 0].map((n) => (
        <i key={n} style={{ "--n": from + n } as CSSProperties} />
      ))}
    </span>
  );
}
