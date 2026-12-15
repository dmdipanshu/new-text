import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "QuickShare — private text & file transfer",
  description: "Share text and files between devices with a 4-digit room code and direct encrypted peer-to-peer transfer. No database or cloud file storage.",
  applicationName: "QuickShare",
};

export const viewport: Viewport = {
  themeColor: "#f3f6fa",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
