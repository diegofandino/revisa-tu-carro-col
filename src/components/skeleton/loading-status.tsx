"use client";

import { useEffect, useState } from "react";
import { LOADING_ANNOUNCE_DELAY_MS } from "./constants/loading";
import { nextLoadingMessage } from "./loading-message";

/** Last message announced in this tab, shared by every loading view (see nextLoadingMessage). */
let lastMessage = "";

/**
 * One polite status per loading view. It renders empty and gets its text after a short delay:
 * live regions announce changes, so text present when the region appears would not be read.
 */
export function LoadingStatus() {
  const [message, setMessage] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => {
      const next = nextLoadingMessage(lastMessage);
      lastMessage = next;
      setMessage(next);
    }, LOADING_ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <p role="status" className="visually-hidden">
      {message}
    </p>
  );
}
