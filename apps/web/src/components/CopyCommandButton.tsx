"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

export function CopyCommandButton({
  text,
  label = "Copy",
  id,
  className = "btn btn-secondary btn-sm",
}: {
  text: string;
  label?: string;
  id?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback
    }
  }

  return (
    <button type="button" id={id} className={className} onClick={handleCopy}>
      {copied ? <Check size={13} /> : <Copy size={13} />}
      <span>{copied ? "Copied" : label}</span>
    </button>
  );
}
