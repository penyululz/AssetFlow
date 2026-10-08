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
  wrench: "M14 6a4 4 0 0 0 5 5l-9 9-4-4 9-9a4 4 0 0 1 4-4l-3 3 2 2 3-3",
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
