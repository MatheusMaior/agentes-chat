import { PixelOrbit } from "@/agent/PixelOrbit";

/**
 * The pull-down's mark where a tab root draws its large title (`LargeTitleScreen`'s `drawnTitle`, and Android): the
 * app's pixel orbit, still while the finger pulls and turning once the list reloads, where the system's wheel would
 * be. Android keeps its own wheel as well, which draws over the content. Under the system's large title the gap a pull
 * opens is the system bar's, and its own wheel shows there.
 */
export function PullOrbit({ refreshing }: { refreshing: boolean }) {
  return <PixelOrbit color="sky" size={20} still={!refreshing} />;
}
