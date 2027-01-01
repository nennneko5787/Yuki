import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import "./globals.css";

export const metadata: Metadata = {
  title: "Yuki — 文章で探すAI画像検索",
  description:
    "文章を書くだけ。ローカルAIが画像の特徴と文章の意味を比べて、クロールした作品から探す画像検索サイト。",
};

export const viewport: Viewport = {
  themeColor: "#070912",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja" className="h-full">
      <body className="min-h-full antialiased">{children}</body>
    </html>
  );
}
