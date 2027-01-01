import { svg, type SVGTemplateResult } from "lit-html";

/**
 * Compact geometric movie-studio clapperboard mark shared by the app header and design system.
 * Uses CSS tokens so it stays locked to the normalized design system palette.
 */
export function BrandLogo(): SVGTemplateResult {
  return svg`
    <svg viewBox="0 0 64 64" width="18" height="18" aria-hidden="true">
      <rect x="1" y="1" width="62" height="62" rx="14" fill="var(--bg-surface)" stroke="var(--border)" stroke-width="2.5" />
      <polygon points="10.65,19.64 49.77,11.33 51.13,17.68 12,26" fill="var(--fg)" />
      <polygon points="19.45,17.77 24.83,16.63 22.76,23.71 17.38,24.86" fill="var(--bg)" />
      <polygon points="30.21,15.48 35.59,14.34 33.52,21.43 28.14,22.57" fill="var(--bg)" />
      <polygon points="40.97,13.2 46.35,12.05 44.28,19.14 38.9,20.28" fill="var(--bg)" />
      <rect x="12" y="28" width="40" height="24" rx="2.8" fill="var(--fg)" />
      <polygon points="17.5,28 23,28 26.5,34.5 21,34.5" fill="var(--bg)" />
      <polygon points="28.5,28 34,28 37.5,34.5 32,34.5" fill="var(--bg)" />
      <polygon points="39.5,28 45,28 48.5,34.5 43,34.5" fill="var(--bg)" />
      <rect x="15" y="34.5" width="34" height="14.5" rx="1.4" fill="var(--bg)" />
      <circle cx="21.5" cy="41.8" r="3.2" fill="var(--accent-rec)" />
      <rect x="28" y="39.2" width="16" height="2.2" rx="1.1" fill="var(--fg)" />
      <rect x="28" y="43" width="10" height="2.2" rx="1.1" fill="var(--fg-muted)" />
    </svg>
  `;
}
