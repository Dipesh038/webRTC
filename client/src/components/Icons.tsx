/**
 * Inline SVG icons.
 *
 * Bundled rather than fetched from an icon font or CDN: the whole set is under
 * 2KB, and a call UI should not be waiting on a network request to tell you
 * which button mutes your microphone.
 *
 * All icons inherit `currentColor` and are marked aria-hidden — every control
 * that uses one carries its own accessible label.
 */

interface IconProps {
  size?: number;
  className?: string;
}

function Svg({ size = 20, className, children }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const MicIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" />
    <path d="M5 11a7 7 0 0 0 14 0" />
    <path d="M12 18v3" />
  </Svg>
);

export const MicOffIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M9 9V6a3 3 0 0 1 5.66-1.4" />
    <path d="M15 11.5V12a3 3 0 0 1-4.5 2.6" />
    <path d="M5 11a7 7 0 0 0 10.2 6.2M19 11a7 7 0 0 1-.3 2" />
    <path d="M12 18v3" />
    <path d="m3 3 18 18" />
  </Svg>
);

export const CameraIcon = (props: IconProps) => (
  <Svg {...props}>
    <rect x="2.5" y="6" width="13" height="12" rx="2.5" />
    <path d="m15.5 10.5 6-3v9l-6-3z" />
  </Svg>
);

export const CameraOffIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M15.5 12.5V15a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 15V9A2.5 2.5 0 0 1 5 6.5h1" />
    <path d="M10 6.5h3A2.5 2.5 0 0 1 15.5 9v.5" />
    <path d="m15.5 10.5 6-3v9l-3.5-1.75" />
    <path d="m3 3 18 18" />
  </Svg>
);

export const ScreenShareIcon = (props: IconProps) => (
  <Svg {...props}>
    <rect x="2.5" y="4" width="19" height="13" rx="2.5" />
    <path d="M8.5 20.5h7" />
    <path d="M12 13.5v-6M9.5 10 12 7.5 14.5 10" />
  </Svg>
);

export const ScreenShareOffIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M21.5 15.4V6.5A2.5 2.5 0 0 0 19 4H9.6" />
    <path d="M5.6 4A2.5 2.5 0 0 0 2.5 6.5v8A2.5 2.5 0 0 0 5 17h12" />
    <path d="M8.5 20.5h7" />
    <path d="m3 3 18 18" />
  </Svg>
);

export const ZoomInIcon = (props: IconProps) => (
  <Svg {...props}>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="m20 20-4.7-4.7M10.5 8v5M8 10.5h5" />
  </Svg>
);

export const ZoomOutIcon = (props: IconProps) => (
  <Svg {...props}>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="m20 20-4.7-4.7M8 10.5h5" />
  </Svg>
);

export const ResetIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" />
    <path d="M4 4v4h4" />
  </Svg>
);

export const FullscreenIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9" />
    <path d="M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9" />
    <path d="M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15" />
    <path d="M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15" />
  </Svg>
);

export const FullscreenExitIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M9 4v3.5A1.5 1.5 0 0 1 7.5 9H4" />
    <path d="M20 9h-3.5A1.5 1.5 0 0 1 15 7.5V4" />
    <path d="M15 20v-3.5a1.5 1.5 0 0 1 1.5-1.5H20" />
    <path d="M4 15h3.5A1.5 1.5 0 0 1 9 16.5V20" />
  </Svg>
);

export const SpeakerIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M11 5 6.5 8.5H3.5v7h3L11 19z" />
    <path d="M14.5 9.5a3.5 3.5 0 0 1 0 5M17 7a7 7 0 0 1 0 10" />
  </Svg>
);

export const SpeakerOffIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M11 5 6.5 8.5H3.5v7h3L11 19z" />
    <path d="m15 10 5 4M20 10l-5 4" />
  </Svg>
);

export const ChatIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M20 12a7.5 7.5 0 0 1-7.5 7.5H8l-4 3v-3.9A7.5 7.5 0 0 1 12.5 4.5 7.5 7.5 0 0 1 20 12Z" />
  </Svg>
);

export const HangUpIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M2.5 10.5c5.5-3.5 13.5-3.5 19 0v3.2a1.6 1.6 0 0 1-2 1.55l-2.7-.68a1.6 1.6 0 0 1-1.2-1.55v-1.4a12.6 12.6 0 0 0-7.2 0v1.4a1.6 1.6 0 0 1-1.2 1.55l-2.7.68a1.6 1.6 0 0 1-2-1.55Z" />
  </Svg>
);

export const CopyIcon = (props: IconProps) => (
  <Svg {...props}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5" />
  </Svg>
);

export const CheckIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="m4.5 12.5 5 5 10-11" />
  </Svg>
);

export const LinkIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M10 13.5a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1.5 1.5" />
    <path d="M14 10.5a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1.5-1.5" />
  </Svg>
);

export const PlusIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);

export const ArrowRightIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M4 12h15M13 6l6 6-6 6" />
  </Svg>
);

export const SendIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M4 12 20.5 4.5 13.5 21l-2.6-7z" />
    <path d="M10.9 14 4 12" />
  </Svg>
);

export const CloseIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="m6 6 12 12M18 6 6 18" />
  </Svg>
);

export const WarningIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M12 4.5 21 19.5H3z" />
    <path d="M12 10v4M12 17h.01" />
  </Svg>
);

export const TerminalIcon = (props: IconProps) => (
  <Svg {...props}>
    <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
    <path d="m7.5 10 2.5 2.5L7.5 15M13 15.5h4" />
  </Svg>
);

export const UserIcon = (props: IconProps) => (
  <Svg {...props}>
    <circle cx="12" cy="8.5" r="3.75" />
    <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
  </Svg>
);

export const ShieldIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M12 3 5 6v6c0 4.2 2.9 7.7 7 9 4.1-1.3 7-4.8 7-9V6z" />
  </Svg>
);
