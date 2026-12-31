"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** The browser's Back restores a page from the client cache; a lesson finished meanwhile would still look open. */
export function RefreshOnShow() {
  const router = useRouter();
  useEffect(() => router.refresh(), [router]);
  return null;
}
