"use client";

import { useEffect, useState } from "react";

/**
 * Earth backdrop for the auth split layout (LOGIN-UI-ORDER):
 * - desktop: right 58% full-height looping muted rotating earth video
 * - mobile: compact top strip above the form (form remains fully usable)
 * - prefers-reduced-motion: static earth.png poster instead of video
 * - dark blend on the left edge into the page background, centered globe
 */
export default function EarthBackdrop() {
  // Start with the still poster so reduced-motion users never see autoplay;
  // normal users switch to the video after matchMedia confirms motion is OK.
  const [reduceMotion, setReduceMotion] = useState(true);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduceMotion(mq.matches);
    apply();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
    mq.addListener(apply);
    return () => mq.removeListener(apply);
  }, []);

  return (
    <div
      aria-hidden="true"
      className="relative order-first h-44 w-full shrink-0 overflow-hidden border-b border-border bg-black lg:order-none lg:col-start-2 lg:row-start-1 lg:h-auto lg:min-h-dvh lg:border-b-0"
    >
      {reduceMotion ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src="/earth.png"
          alt=""
          className="absolute inset-0 h-full w-full object-cover object-center"
        />
      ) : (
        <video
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center"
          autoPlay
          muted
          loop
          playsInline
          preload="metadata"
          poster="/earth.png"
        >
          <source src="/earth-rotating.mp4" type="video/mp4" />
        </video>
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-background/85 via-background/20 to-transparent lg:from-background lg:via-background/10" />
    </div>
  );
}
