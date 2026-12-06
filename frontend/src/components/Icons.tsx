import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function base({ size = 16, ...rest }: IconProps) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    focusable: false,
    ...rest,
  };
}

export const LockIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </svg>
);

export const TeamIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <circle cx="9" cy="8" r="3" />
    <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
    <path d="M16 5.5a3 3 0 0 1 0 5.5M17.5 14.5A5.5 5.5 0 0 1 20.5 19" />
  </svg>
);

export const RefreshIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="M20 11a8 8 0 0 0-14.5-4.5L4 8" />
    <path d="M4 4v4h4" />
    <path d="M4 13a8 8 0 0 0 14.5 4.5L20 16" />
    <path d="M20 20v-4h-4" />
  </svg>
);

export const FileIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
  </svg>
);

export const FolderIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </svg>
);

export const PlusIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const SendIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="M4 12 20 4l-6 16-3-7z" />
  </svg>
);

export const PlugIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="M9 3v5M15 3v5" />
    <path d="M6 8h12v3a6 6 0 0 1-12 0z" />
    <path d="M12 17v4" />
  </svg>
);

export const CheckIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="m5 12 4.5 4.5L19 7" />
  </svg>
);

export const AlertIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="M12 4 2.5 20h19z" />
    <path d="M12 10v4M12 17.5v.01" />
  </svg>
);

export const CloseIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);

export const ShareIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="M12 15V3M7 8l5-5 5 5" />
    <path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
  </svg>
);

export const ChevronIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="m6 9 6 6 6-6" />
  </svg>
);

export const SyncIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3" />
    <path d="M18 3v4h-4M6 21v-4h4" />
  </svg>
);

export const UserIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <circle cx="12" cy="8" r="3.5" />
    <path d="M5 20a7 7 0 0 1 14 0" />
  </svg>
);

export const LogoutIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" />
    <path d="M10 16l-4-4 4-4M6 12h10" />
  </svg>
);

export const CopyIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V6a2 2 0 0 1 2-2h8" />
  </svg>
);

export const ExternalIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <path d="M14 4h6v6M20 4l-9 9" />
    <path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
  </svg>
);

export const MonitorIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <rect x="3" y="4" width="18" height="12" rx="2" />
    <path d="M8 20h8M12 16v4" />
  </svg>
);

export const ServerIcon = (p: IconProps) => (
  <svg aria-hidden="true" {...base(p)}>
    <rect x="4" y="4" width="16" height="7" rx="1.5" />
    <rect x="4" y="13" width="16" height="7" rx="1.5" />
    <path d="M8 7.5h.01M8 16.5h.01" />
  </svg>
);
