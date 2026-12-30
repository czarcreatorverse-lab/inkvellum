import { ImageResponse } from "next/og";
import { InkVellumMark } from "@/components/InkVellumMark";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

/** Fills the square: iOS rounds the corners itself. */
export default function AppleIcon() {
  return new ImageResponse(<div style={{ display: "flex", width: "100%", height: "100%", alignItems: "center", justifyContent: "center", background: "#0A090F" }}><InkVellumMark size={120} variant="dark-bg" /></div>, size);
}
