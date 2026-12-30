import { MARK_LEFT, MARK_RIGHT } from "@/lib/mark";

interface Props { size?: number; variant?: "dark-bg" | "light-bg" | "badge"; className?: string }

/** The logo. Decorative, because the name always stands beside it. Without a badge it is cropped to the mark itself. */
export function InkVellumMark({ size = 28, variant = "badge", className }: Props) {
  const badge = variant === "badge";
  return (
    <svg width={size} height={size} viewBox={badge ? "0 0 512 512" : "86 86 340 340"} className={className} aria-hidden="true" focusable="false">
      {badge && <rect width="512" height="512" rx="113" fill="#0A090F" />}
      <path fill={variant === "light-bg" ? "#0A090F" : "#FFFFFF"} d={MARK_LEFT} />
      <path fill="#7132F5" d={MARK_RIGHT} />
    </svg>
  );
}
