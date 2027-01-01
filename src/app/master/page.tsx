import type { Metadata } from "next";

import MasterClient from "@/components/MasterClient";

export const metadata: Metadata = {
  title: "Yuki Master Console",
  robots: { index: false, follow: false },
};

export default function MasterPage() {
  return <MasterClient />;
}
