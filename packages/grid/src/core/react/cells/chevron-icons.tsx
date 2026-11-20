// Expansion chevrons for tree and expandable cells. GridCore renders plain
// DOM and depends on no icon library, so the two glyphs are drawn here.

type ChevronProps = {
  readonly size: number;
  readonly strokeWidth: number;
  readonly "aria-hidden": "true";
};

function Chevron({
  path,
  size,
  strokeWidth,
  ...rest
}: ChevronProps & { readonly path: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...rest}
    >
      <path d={path} />
    </svg>
  );
}

export function ChevronDown(props: ChevronProps) {
  return <Chevron {...props} path="m6 9 6 6 6-6" />;
}

export function ChevronRight(props: ChevronProps) {
  return <Chevron {...props} path="m9 18 6-6-6-6" />;
}
