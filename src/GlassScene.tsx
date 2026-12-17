// A single stationary landscape is shared by the chrome, the pages and first run.
// The SVG scales with the viewport. No per-card canvas or scroll-position tracking.
export function GlassScene() {
  return <div className="glass-scene" aria-hidden="true">
    <svg viewBox="0 0 1440 960" preserveAspectRatio="none">
      <defs>
        <linearGradient id="iceFold" x1="0" y1="0" x2=".36" y2="1">
          <stop stopColor="var(--ice-line)" stopOpacity=".9" />
          <stop offset=".075" stopColor="var(--ice-line)" stopOpacity=".23" />
          <stop offset=".35" stopColor="var(--ice-line)" stopOpacity="0" />
          <stop offset="1" stopColor="var(--ice-depth)" stopOpacity=".6" />
        </linearGradient>
        <linearGradient id="iceShore" x2="0" y2="1">
          <stop stopColor="var(--ice-depth)" stopOpacity=".36" />
          <stop offset=".83" stopColor="var(--ice-depth)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="iceLight">
          <stop stopColor="var(--ice-line)" stopOpacity="0" />
          <stop offset=".62" stopColor="var(--ice-line)" stopOpacity=".83" />
          <stop offset="1" stopColor="var(--ice-line)" stopOpacity=".09" />
        </linearGradient>
      </defs>
      <g fill="url(#iceShore)">
        <path d="M0 225 Q85 232 175 309 T381 344 Q554 309 690 400 L956 562 H0Z"/>
        <path d="M1440 107 Q1350 190 1265 196 T1070 242 T806 326 Q660 343 540 457 H1440Z"/>
        <path d="M1440 227 C1235 208 1190 343 1018 380 S715 390 600 505 H1440Z"/>
      </g>
      <g fill="url(#iceFold)" stroke="url(#iceLight)" strokeWidth="1.6">
        <path d="M-12 293 C287 435 335 674 728 650 S1173 307 1464 273 L1464 1010 H-12Z"/>
        <path d="M-5 819 C298 951 546 680 767 593 C1061 473 1140 665 1464 441 V1020 H-5Z"/>
        <path d="M-5 532 C262 897 710 610 1099 766 Q1347 870 1464 730 V997 H-5Z"/>
      </g>
      <g fill="none" stroke="url(#iceLight)">
        <path d="M526 657 C1065 643 1090 229 1498 253"/>
        <path d="M1002 456 C1181 287 1295 186 1502 185" strokeWidth="2"/>
        <path d="M-15 466 C338 924 716 521 1188 788" strokeWidth="2"/>
        <path d="M-8 727 C172 905 412 872 703 676"/>
      </g>
    </svg>
  </div>;
}
