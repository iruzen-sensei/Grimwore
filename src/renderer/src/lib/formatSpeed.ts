// The speed readout's formatter: the two units a person reads, and the cutoff between them.
// "12.4 MB/s" is what a speed test shows; matching it makes the download's own number comparable.
export function formatSpeed(bytesPerSecond: number): string {
  if (bytesPerSecond >= 1024 * 1024) return `${(bytesPerSecond / 1024 / 1024).toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(bytesPerSecond / 1024))} KB/s`;
}
