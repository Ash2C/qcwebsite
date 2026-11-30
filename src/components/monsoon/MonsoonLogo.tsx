// The Monsoon logo (drop mark and lowercase wordmark). The dark-background version is shown in dark
// mode (the device's, or the one chosen with the light / dark switch), the light one otherwise. Wrapped in the page's h1 so the screen keeps its heading.
export default function MonsoonLogo({ className = "" }: { className?: string }) {
  return (
    <h1 className={`m-0 ${className}`}>
      {/* Two images switched by the dark: variant, so the logo follows the light / dark switch too. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/monsoon/brand/monsoon-logo-marigold-on-light.svg" alt="Monsoon" className="block h-full w-auto dark:hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/monsoon/brand/monsoon-logo-marigold-on-dark.svg" alt="" aria-hidden="true" className="hidden h-full w-auto dark:block" />
    </h1>
  );
}
