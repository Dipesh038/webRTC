import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Copy-to-clipboard with a transient "copied" acknowledgement.
 *
 * The execCommand fallback matters here: navigator.clipboard is unavailable on
 * insecure origins, which is exactly the situation someone testing this over
 * a LAN IP will be in — and the invite link is the one thing they need to copy.
 */
export function useClipboard(resetAfterMs = 2000) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const copy = useCallback(
    async (text: string) => {
      const succeeded = await writeToClipboard(text);
      setCopied(succeeded);
      setFailed(!succeeded);

      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        setFailed(false);
        timerRef.current = null;
      }, resetAfterMs);

      return succeeded;
    },
    [resetAfterMs],
  );

  return { copy, copied, failed };
}

async function writeToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path — permission may simply be denied.
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
