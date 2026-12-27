import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Teen Patti — Play with Friends",
  description: "Real-time multiplayer Teen Patti with virtual coins. Create a room, share the code, and play with friends.",
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
