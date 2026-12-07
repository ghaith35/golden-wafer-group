"use client";

import { useLayoutEffect, useRef } from "react";

export function TicketProductName({ name, size = 14 }: { name: string; size?: number }) {
  const container = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const box = container.current;
    const label = text.current;
    if (!box || !label) return;

    const fit = () => {
      const width = box.getBoundingClientRect().width;
      if (!width) return;
      label.style.fontSize = `${size}px`;
      let measured = label.getBoundingClientRect().width;
      if (measured <= width) return;
      const min = Math.min(size, 8);
      let fitted = Math.max(min, Math.floor((size * width / measured) * 10) / 10);
      label.style.fontSize = `${fitted}px`;
      measured = label.getBoundingClientRect().width;
      while (measured > width && fitted > min) {
        fitted = Math.max(min, Math.round((fitted - 0.1) * 10) / 10);
        label.style.fontSize = `${fitted}px`;
        measured = label.getBoundingClientRect().width;
      }
    };

    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    document.fonts?.addEventListener("loadingdone", fit);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener("loadingdone", fit);
    };
  }, [name, size]);

  return (
    <span ref={container} title={name} className="block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-start font-black leading-tight">
      <bdi ref={text} style={{ fontSize: size }}>{name}</bdi>
    </span>
  );
}
