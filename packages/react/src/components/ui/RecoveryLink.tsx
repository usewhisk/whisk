/** Whisk Cloud's public page for one transfer, where a stuck one can be finished. */
export function RecoveryLink({ url }: { url: string }) {
  return (
    <p className="whisk-help">
      <a href={url} target="_blank" rel="noreferrer noopener">
        Track this transfer
      </a>
    </p>
  );
}
