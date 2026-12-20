import { PixelSky } from "@agenteschat/ui";
import type { SkyOptions } from "@agenteschat/ui/sky/engine";
import { mix, pixelOf, SKY_TONES, softTones } from "@agenteschat/ui/sky/math";
import { cloudAt } from "@agenteschat/ui/sky/workspace";
import { useMemo } from "react";

function atmosphere(): SkyOptions {
  const white = pixelOf(SKY_TONES[7] ?? "rgb(255, 255, 255)");
  let shade = white;
  return {
    pixel: 3,
    light: 0,
    sprites: 0,
    surface: "--pane",
    palette: (bg) => {
      const tones = softTones("sky", bg);
      shade = pixelOf(mix(tones[4] ?? bg, SKY_TONES[7] ?? bg, 0.7));
      return tones;
    },
    base(u, v, t) {
      const x = Math.max(0, (u - 0.04) / 0.96);
      const light = x * x * (3 - 2 * x);
      const drift = Math.sin(5 * x + 0.31 * t + v * 3) * 0.026;
      return light * (1 - v ** 1.54) * (0.95 + drift);
    },
    after: ({ buf, w, h, t, still }) => {
      const area = { x0: 0.38, x1: 1.07, y0: 0.04, y1: 0.65, fade: 0.1 };
      for (let y = 0; y < h; y++)
        for (let x = Math.floor(w * 0.38); x < w; x++) {
          const light = cloudAt(x, y, w, h, (still ? 0 : t) + 10, area);
          if (light) buf[y * w + x] = light === 2 ? white : shade;
        }
    },
  };
}
export function InboxSky() {
  const options = useMemo(atmosphere, []);
  return (
    <span className="ib-brief__sky" aria-hidden="true">
      <PixelSky options={options} />
      <svg className="ib-brief__flight" viewBox="0 0 256 142" fill="none" aria-hidden="true">
        <path
          d="M7 119c19-16 37-4 62-6 36-2 50-37 30-38-15 0-14 26 13 26 18 0 35-11 49-24"
          stroke={SKY_TONES[1]}
          strokeLinecap="round"
          strokeWidth="2.4"
          strokeDasharray="4 7"
        />
        <g>
          <path
            d="M137 60 218 28 196 96 172 74 164 85 161 70Z"
            transform="translate(1,4)"
            fill={SKY_TONES[0]}
            opacity=".24"
          />
          <path
            d="M137 60 218 28 196 96 172 74 164 85 161 70Z"
            fill={SKY_TONES[0]}
            stroke={SKY_TONES[0]}
            strokeWidth="3"
            strokeLinejoin="round"
          />
          <path d="M137 59 218 28 161 69Z" fill="white" stroke="white" strokeWidth="2.3" strokeLinejoin="round" />
          <path d="m161 69 57-41-48 45-6 12Z" fill={SKY_TONES[4]} />
          <path d="m164 85 6-12 9 5Z" fill={SKY_TONES[1]} />
          <path
            d="M170 73 218 28 196 96Z"
            fill={SKY_TONES[6]}
            stroke={SKY_TONES[6]}
            strokeWidth="2.3"
            strokeLinejoin="round"
          />
          <path d="M170 73 218 28 192 83Z" fill="white" />
        </g>
        <g fill="white" shapeRendering="crispEdges">
          <path d="M125 33h4v5h5v4h-5v5h-4v-5h-5v-4h5zM226 65h3v4h4v3h-4v4h-3v-4h-4v-3h4z" />
          <path d="M105 52h4v4h-4zM208 15h4v4h-4zM238 92h4v4h-4z" />
        </g>
      </svg>
    </span>
  );
}
