import Image from "next/image";
import logo from "../app/assets/association-logo.svg";

export function PlatformLogo({ size }: { size: number }) {
  return (
    <Image
      className="platform-logo"
      src={logo}
      alt="福州市新能源充换电产业协会"
      width={size}
      height={size}
      loading="eager"
      unoptimized
    />
  );
}
