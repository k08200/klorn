/** The arc of light behind the frame (founder design v10). Decoration only. */
const ARC = "M-40 296 Q800 56 1640 296";

export function FrameLight() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 1600 900"
      preserveAspectRatio="none"
      className="ph-light"
    >
      <defs>
        <linearGradient
          id="ph-arc"
          gradientUnits="userSpaceOnUse"
          x1="-360"
          x2="1300"
          y1="0"
          y2="0"
        >
          <stop stopColor="#6fa4ff" stopOpacity=".45" />
          <stop offset=".3" stopColor="#9cc2ff" />
          <stop offset=".46" stopColor="#eaf2ff" />
          <stop offset=".62" stopColor="#cfe2ff" />
          <stop offset="1" stopColor="#7fb0ff" stopOpacity=".3" />
        </linearGradient>
        <linearGradient
          id="ph-below"
          gradientUnits="userSpaceOnUse"
          x1="0"
          x2="0"
          y1="176"
          y2="1100"
        >
          <stop stopColor="#5f98ff" stopOpacity=".95" />
          <stop offset=".3" stopColor="#2f6bff" stopOpacity=".75" />
          <stop offset="1" stopColor="#1a45c2" stopOpacity=".9" />
        </linearGradient>
        {[
          ["ph-glow", "26"],
          ["ph-edge", "1.6"],
        ].map(([id, blur]) => (
          <filter
            key={id}
            id={id}
            colorInterpolationFilters="sRGB"
            x="-10%"
            y="-60%"
            width="120%"
            height="220%"
          >
            <feGaussianBlur stdDeviation={blur} />
          </filter>
        ))}
      </defs>
      <path d={`${ARC} V4000 H-40Z`} fill="url(#ph-below)" />
      <path d={ARC} fill="none" stroke="url(#ph-arc)" strokeWidth="34" filter="url(#ph-glow)" />
      <path d={ARC} fill="none" stroke="url(#ph-arc)" strokeWidth="5" filter="url(#ph-edge)" />
    </svg>
  );
}
