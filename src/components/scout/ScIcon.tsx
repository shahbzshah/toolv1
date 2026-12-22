"use client";

/** Tiny stroke icon set for the Scout screens (ported from the crawler's sprite). */
export type ScIconName =
  | "home"
  | "spark"
  | "compass"
  | "chat"
  | "file"
  | "folder"
  | "clip"
  | "globe"
  | "mic"
  | "up"
  | "download"
  | "refresh"
  | "trash"
  | "external"
  | "chev"
  | "search";

const PATHS: Record<ScIconName, JSX.Element> = {
  home: <path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
  spark: <path d="M12 3l1.9 5.4L19.5 10l-5.6 1.6L12 17l-1.9-5.4L4.5 10l5.6-1.6z" />,
  compass: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M16 8l-2.2 5.8L8 16l2.2-5.8z" />
    </>
  ),
  chat: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1.1-5A8 8 0 1 1 21 12z" />,
  file: (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4M9 12h6M9 16h6" />
    </>
  ),
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  clip: <path d="M21 12l-8.5 8.5a5 5 0 0 1-7-7L14 5a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 8" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c3 3.5 3 14 0 18M12 3c-3 3.5-3 14 0 18" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </>
  ),
  up: <path d="M12 19V5M5 12l7-7 7 7" />,
  download: <path d="M12 3v12M7 10l5 5 5-5M4 21h16" />,
  refresh: <path d="M20 11a8 8 0 0 0-14-5L4 8M4 4v4h4M4 13a8 8 0 0 0 14 5l2-2M20 20v-4h-4" />,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14" />,
  external: <path d="M14 4h6v6M20 4l-9 9M11 6H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-5" />,
  chev: <path d="M6 9l6 6 6-6" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M21 21l-4.3-4.3" />
    </>
  ),
};

export default function ScIcon({ name, small = false, className = "" }: { name: ScIconName; small?: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`sc-ic${small ? " sm" : ""} ${className}`.trim()}
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
