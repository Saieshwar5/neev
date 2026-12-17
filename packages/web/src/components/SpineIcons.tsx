import React from "react";

const baseProps = {
  width: 17,
  height: 17,
  viewBox: "0 0 20 20",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "square" as const,
  strokeLinejoin: "miter" as const,
};

export function HomeIcon() {
  return (
    <svg {...baseProps}>
      <path d="M3 9.2 10 3.2l7 6v7.6H3V9.2Z" />
      <path d="M8 16.8v-4.5h4v4.5" />
    </svg>
  );
}

export function CliIcon() {
  return (
    <svg {...baseProps}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="1" />
      <path d="M6 8l2.5 2L6 12" />
      <path d="M10.5 12H14" />
    </svg>
  );
}

export function WebIcon() {
  return (
    <svg {...baseProps}>
      <circle cx="10" cy="10" r="7" />
      <ellipse cx="10" cy="10" rx="3.2" ry="7" />
      <path d="M3.2 10h13.6" />
    </svg>
  );
}

export function AppsIcon() {
  return (
    <svg {...baseProps}>
      <rect x="3" y="3" width="5.5" height="5.5" />
      <rect x="11.5" y="3" width="5.5" height="5.5" />
      <rect x="3" y="11.5" width="5.5" height="5.5" />
      <rect x="11.5" y="11.5" width="5.5" height="5.5" />
    </svg>
  );
}

export function MaxLeftIcon() {
  return (
    <svg {...baseProps}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="1" />
      <path d="M13 3.5v13" />
      <path d="M6.5 10h4M8.5 8l2 2-2 2" />
    </svg>
  );
}

export function MaxRightIcon() {
  return (
    <svg {...baseProps}>
      <path d="M4 8.5V4h4.5M16 11.5V16h-4.5" />
      <path d="M4 4l5 5M16 16l-5-5" />
    </svg>
  );
}

export function SplitIcon() {
  return (
    <svg {...baseProps}>
      <rect x="2.5" y="3.5" width="15" height="13" rx="1" />
      <path d="M10 3.5v13" />
    </svg>
  );
}
