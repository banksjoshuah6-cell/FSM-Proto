import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import "./globals.css";

// Plex Sans for everything, Plex Mono for every figure.
//
// Nobody else in this category uses a monospace as a brand signature, which is
// odd given that dispatchers and technicians spend all day reading times,
// durations and money. Tabular figures mean a column of them lines up instead
// of jittering by glyph width.
//
// Self-hosted by next/font at build time: no request to Google at runtime, no
// layout shift, and it works in a basement with no signal.
const plexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-plex-sans",
  display: "swap",
});

const plexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-plex-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Brazely",
  description: "Dispatch, technicians and billing for commercial service contractors.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${plexSans.variable} ${plexMono.variable}`}>
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
