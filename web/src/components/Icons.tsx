import { ICONS, type IconName } from "../core/icons.ts";

export function Icon({
  name,
  size = 16,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  const definition = ICONS[name];
  const viewBox =
    "viewBox" in definition ? (definition as { viewBox: string }).viewBox : "0 0 16 16";
  return (
    <svg
      viewBox={viewBox}
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      className={className ? `icon ${className}` : "icon"}
      dangerouslySetInnerHTML={{ __html: definition.paths }}
    />
  );
}
