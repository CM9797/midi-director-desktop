import React from 'react';

interface BrandLogoProps {
  compact?: boolean;
}

/**
 * Single-color monochrome typographic identity for MIDI Director.
 * High-visibility solid cyan icon with clean negative-space "MD" lettering
 * paired with weight-contrasted single-color wordmark typography.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({ compact = false }) => {
  return (
    <div className="flex items-center gap-2.5 shrink-0 select-none text-cyan-400">
      <svg
        width="32"
        height="32"
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <defs>
          <mask id="md-cutout-mask">
            <rect width="32" height="32" rx="7" fill="white" />
            {/* Clean bold M cutout */}
            <path
              d="M5.2 22.5V9.5H8.2L11.4 15.8L14.6 9.5H17.5V22.5H15V14.2L12.2 19.6H10.6L7.8 14.2V22.5H5.2Z"
              fill="black"
            />
            {/* Clean bold D cutout */}
            <path
              d="M19.4 9.5H23.1C26.5 9.5 28.4 11.7 28.4 16C28.4 20.3 26.5 22.5 23.1 22.5H19.4V9.5ZM22 11.8V20.2H23C24.9 20.2 25.8 18.9 25.8 16C25.8 13.1 24.9 11.8 23 11.8H22Z"
              fill="black"
            />
          </mask>
        </defs>
        <rect
          width="32"
          height="32"
          rx="7"
          fill="currentColor"
          mask="url(#md-cutout-mask)"
        />
      </svg>

      {!compact && (
        <span className="font-display text-[19px] leading-none whitespace-nowrap shrink-0">
          <span className="font-bold tracking-[-0.03em]">MIDI</span>
          <span className="font-normal tracking-[0.02em] ml-0.5">director</span>
        </span>
      )}
    </div>
  );
};
