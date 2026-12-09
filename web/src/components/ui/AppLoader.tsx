/**
 * The one FinTrack loader: the logo tile with an orbiting ring and a soft pulse.
 * <AppLoader /> for a page/section, <AppLoader size="sm" inline /> inside buttons or rows.
 */
export default function AppLoader({ label = "Loading…", size = "md", inline = false }: { label?: string; size?: "sm" | "md" | "lg"; inline?: boolean }) {
  const dim = size === "sm" ? "h-6 w-6 text-xs rounded-md" : size === "lg" ? "h-16 w-16 text-3xl rounded-2xl" : "h-11 w-11 text-xl rounded-xl";
  const tile = (
    <span className="ft-loader relative inline-flex shrink-0 items-center justify-center" role="status" aria-label={label}>
      <span className={`ft-loader-tile flex ${dim} items-center justify-center bg-gradient-to-br from-primary via-orange-500 to-danger font-bold text-white shadow-lg shadow-primary/20`}>F</span>
      <span className="ft-loader-ring" aria-hidden />
    </span>
  );
  if (inline) return tile;
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-20 text-muted">
      {tile}
      {label && <p className="text-xs font-medium tracking-wide">{label}</p>}
    </div>
  );
}
