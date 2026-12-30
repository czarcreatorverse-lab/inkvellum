import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "inkVellum",
    short_name: "inkVellum",
    start_url: "/",
    display: "standalone",
    theme_color: "#0A090F",
    background_color: "#0A090F",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
      { src: "/apple-icon", sizes: "180x180", type: "image/png" },
    ],
  };
}
