// One stroke icon set for every control: 16 px on a 16 grid, 1.5 px strokes, currentColor.
import type { ReactNode, SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 16, children, ...rest }: P & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const IconPlay = (p: P) => (
  <Svg {...p}>
    <path d="M5 3.5v9l7.5-4.5z" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconPause = (p: P) => (
  <Svg {...p}>
    <path d="M5.5 3.5v9M10.5 3.5v9" strokeWidth={2} />
  </Svg>
);
export const IconSkip = (p: P) => (
  <Svg {...p}>
    <path d="M3.5 3.5v9l6.5-4.5z" fill="currentColor" stroke="none" />
    <path d="M12 3.5v9" strokeWidth={1.8} />
  </Svg>
);
export const IconPeek = (p: P) => (
  <Svg {...p}>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M9.5 3v10" />
    <path d="M11 6h1.5M11 8h1.5" />
  </Svg>
);
export const IconCopy = (p: P) => (
  <Svg {...p}>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M3.5 10.5h-.5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1v.5" />
  </Svg>
);
export const IconArrowRight = (p: P) => (
  <Svg {...p}>
    <path d="M3 8h10M9 4l4 4-4 4" />
  </Svg>
);
export const IconArrowUpRight = (p: P) => (
  <Svg {...p}>
    <path d="M5 11l6-6M6 5h5v5" />
  </Svg>
);
export const IconSearch = (p: P) => (
  <Svg {...p}>
    <circle cx="7" cy="7" r="4.25" />
    <path d="M10.2 10.2L13.5 13.5" />
  </Svg>
);
export const IconClose = (p: P) => (
  <Svg {...p}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Svg>
);
export const IconChevronDown = (p: P) => (
  <Svg {...p}>
    <path d="M4.5 6.5L8 10l3.5-3.5" />
  </Svg>
);
export const IconChevronUpDown = (p: P) => (
  <Svg {...p}>
    <path d="M5 6l3-3 3 3M5 10l3 3 3-3" />
  </Svg>
);
export const IconHelp = (p: P) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="6" />
    <path d="M6.4 6.3a1.7 1.7 0 0 1 3.2.7c0 1.2-1.6 1.4-1.6 2.5" />
    <circle cx="8" cy="11.4" r=".5" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconRefresh = (p: P) => (
  <Svg {...p}>
    <path d="M13 8a5 5 0 1 1-1.5-3.6" />
    <path d="M13 2.5v3h-3" />
  </Svg>
);
export const IconBolt = (p: P) => (
  <Svg {...p}>
    <path d="M9 1.8L3.5 9h4l-.6 5.2L12.5 7h-4z" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconDownload = (p: P) => (
  <Svg {...p}>
    <path d="M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10" />
  </Svg>
);
export const IconLink = (p: P) => (
  <Svg {...p}>
    <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-.6.6" />
    <path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l.6-.6" />
  </Svg>
);
export const IconCheck = (p: P) => (
  <Svg {...p}>
    <path d="M3.5 8.5l3 3 6-7" />
  </Svg>
);
export const IconKeyboard = (p: P) => (
  <Svg {...p}>
    <rect x="1.5" y="4" width="13" height="8" rx="1.5" />
    <path d="M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M4.5 9.5h7" />
  </Svg>
);
export const IconCommand = (p: P) => (
  <Svg {...p}>
    <path d="M6 6V4.5A1.5 1.5 0 1 0 4.5 6H6zm0 0h4M6 6v4m4-4V4.5A1.5 1.5 0 1 1 11.5 6H10zm0 0v4m0 0h1.5a1.5 1.5 0 1 1-1.5 1.5V10zm0 0H6m0 0v1.5A1.5 1.5 0 1 1 4.5 10H6z" />
  </Svg>
);
export const IconSort = (p: P) => (
  <Svg {...p}>
    <path d="M4.5 3v10M2.5 11l2 2 2-2M11.5 13V3M9.5 5l2-2 2 2" />
  </Svg>
);
export const IconFilter = (p: P) => (
  <Svg {...p}>
    <path d="M2.5 3.5h11l-4.2 5v4l-2.6 1v-5z" />
  </Svg>
);
export const IconDoctor = (p: P) => (
  <Svg {...p}>
    <path d="M4 2.5v3.5a3 3 0 0 0 6 0V2.5" />
    <path d="M7 9v1.5a2.5 2.5 0 0 0 5 0V9" />
    <circle cx="12" cy="7.5" r="1.5" />
  </Svg>
);
export const IconTrend = (p: P) => (
  <Svg {...p}>
    <path d="M2 11.5l3.5-3.5 2.5 2.5 5.5-6" />
    <path d="M10 4.5h3.5V8" />
  </Svg>
);
export const IconPrinter = (p: P) => (
  <Svg {...p}>
    <path d="M4.5 6V2.5h7V6" />
    <rect x="2" y="6" width="12" height="5.5" rx="1" />
    <path d="M4.5 9.5h7v4h-7z" />
  </Svg>
);
export const IconShare = (p: P) => (
  <Svg {...p}>
    <path d="M8 10V2.5M5 5.5l3-3 3 3" />
    <path d="M3.5 8v4.5a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V8" />
  </Svg>
);
export const IconPlus = (p: P) => (
  <Svg {...p}>
    <path d="M8 3v10M3 8h10" />
  </Svg>
);
export const IconCode = (p: P) => (
  <Svg {...p}>
    <path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5" />
  </Svg>
);
export const IconGauge = (p: P) => (
  <Svg {...p}>
    <path d="M2.5 11a5.5 5.5 0 1 1 11 0" />
    <path d="M8 11l2.5-3.5" />
  </Svg>
);
export const IconZoom = (p: P) => (
  <Svg {...p}>
    <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
  </Svg>
);
export const IconLayers = (p: P) => (
  <Svg {...p}>
    <path d="M8 2.5l5.5 3L8 8.5l-5.5-3z" />
    <path d="M2.5 8.5L8 11.5l5.5-3" />
  </Svg>
);
export const IconDot = (p: P) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="3" fill="currentColor" stroke="none" />
  </Svg>
);

/** three sliders: build a rule by tuning it */
export function IconSliders(p: P) {
  return (
    <Svg {...p}>
      <path d="M3 4h4M10 4h3M3 8h1M7 8h6M3 12h6M12 12h1" />
      <circle cx="8.5" cy="4" r="1.5" />
      <circle cx="5.5" cy="8" r="1.5" />
      <circle cx="10.5" cy="12" r="1.5" />
    </Svg>
  );
}

/** stacked bars: show as a histogram */
export function IconBars(p: P) {
  return (
    <Svg {...p}>
      <path d="M2.5 13.5h11M4 13V9.5M6.5 13V5M9 13V3M11.5 13V7.5" />
    </Svg>
  );
}

/** drifting dots: let them drift */
export function IconDrift(p: P) {
  return (
    <Svg {...p}>
      <circle cx="4" cy="5" r="1" />
      <circle cx="11" cy="4" r="1" />
      <circle cx="7.5" cy="8.5" r="1" />
      <circle cx="3.5" cy="11.5" r="1" />
      <circle cx="12" cy="11" r="1" />
    </Svg>
  );
}
