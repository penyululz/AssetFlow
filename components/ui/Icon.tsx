const paths = {
  home: "M3 11.5 12 4l9 7.5M6 10v10h12V10",
  box: "M3 8l9-4 9 4v8l-9 4-9-4V8zm0 0 9 4 9-4M12 12v8",
  people: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zm-6 9a6 6 0 0 1 12 0M16 5a3.5 3.5 0 0 1 0 6.5M18 15a6 6 0 0 1 3 5",
  plus: "M12 5v14M5 12h14",
  check: "M5 12.5l4.5 4.5L19 7.5",
  warning: "M12 4 2.5 20h19L12 4zm0 6v5m0 2.5v.5",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm0-14v5l3 2",
  close: "M6 6l12 12M18 6 6 18",
  monitor: "M3 5h18v11H3zM8 20h8M12 16v4",
  wrench: "M16.71 4.8A5 5 0 0 0 10.44 11.52L4.78 17.18a1.8 1.8 0 0 0 2.54 2.54L12.98 14.06A5 5 0 0 0 19.7 7.79L17.93 9.56 14.94 6.57z",
  stack: "M12 3 3 8l9 5 9-5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zm5-1.5L20 20",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm0-10v6m0-9v.5",
  flask: "M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3M7.5 15h9",
  pencil: "M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4",
  archive: "M3 5h18v4H3zM5 9v10h14V9M10 13h4",
  undo: "M9 7 4 12l5 5M4 12h10a5 5 0 0 1 0 10h-2",
  back: "M15 5l-7 7 7 7",
  move: "M4 8h13l-3-3M20 16H7l3 3",
  minus: "M5 12h14",
  bell: "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4l2-2zM10 21h4",
  clipboard: "M9 4h6v3H9zM7 5H5v16h14V5h-2M9 14l2 2 4-4",
  cart: "M3 4h2l2.5 11h10L20 7H6.5M9 19.5v.5M17 19.5v.5",
  file: "M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h6",
  key: "M15 8a4 4 0 1 1-3.5 6H9v3H6v3H3v-3l6.3-6.3A4 4 0 0 1 15 8z",
  pin: "M12 21s7-6.2 7-11a7 7 0 0 0-14 0c0 4.8 7 11 7 11zm0-8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  sliders: "M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4",
  panel: "M4 5h16v14H4zM9 5v14",
  chevron: "M9 6l6 6-6 6",
  down: "M6 9l6 6 6-6",
  building: "M4 21V5l8-2v18M12 9l8 2v10M2 21h20M7.5 8.5v.5M7.5 12.5v.5M7.5 16.5v.5M16 14.5v.5M16 17.5v.5",
  upload: "M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4",
  printer: "M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6zM17 11.5h1",
  handout: "M10 5H4v14h6M9 12h12m-5-5 5 5-5 5",
  attachment: "m20 11-8.6 8.6a5 5 0 0 1-7-7L14 3a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8",
  download: "M12 4v12m0 0-4.5-4.5M12 16l4.5-4.5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4",
  gear: "M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4zM19 12a7 7 0 0 0-.1-1.3l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2.2-1.3L14 3h-4l-.4 2.4a7 7 0 0 0-2.2 1.3l-2.3-.9-2 3.4 2 1.5a7 7 0 0 0 0 2.6l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2.2 1.3L10 21h4l.4-2.4a7 7 0 0 0 2.2-1.3l2.3.9 2-3.4-2-1.5c.1-.4.1-.9.1-1.3z",
  filter: "M4 6h16M7 12h10M10 18h4",
  columns: "M4 5h16v14H4zM9.5 5v14M14.5 5v14",
  sort: "M8 5v14m0 0-3.5-3.5M8 19l3.5-3.5M16 19V5m0 0-3.5 3.5M16 5l3.5 3.5",
  bookmark: "M7 4h10v16l-5-3.5L7 20V4z",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  /** A clock turned back: what happened before. */
  history: "M4 12a8 8 0 1 0 2.6-5.9L4 8.5M4 4v4.5h4.5M12 8v4.5l3 2",
  calendar: "M5 6h14v14H5zM5 10h14M9 3.5V8M15 3.5V8",
  pause: "M9 5v14M15 5v14",
  play: "M8 5l11 7-11 7z",
  unlink: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1M4 4l16 16",
  menu: "M4 7h16M4 12h16M4 17h16",
  list: "M4 6.5 5.5 8 8 5.5M4 13l1.5 1.5L8 12M11 7h9M11 13.5h9M11 19h9M5 19h1.5",
} as const;

export type IconName = keyof typeof paths;

/** Decorative line icon. Always paired with visible text, so it is hidden from screen readers. */
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={paths[name]} />
    </svg>
  );
}
