import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ImageResponse } from "next/og";
import { APPLE_ICON_SIZE, iconColours, siteIcon } from "@/lib/site-icon";

export const size = APPLE_ICON_SIZE;
export const contentType = "image/png";

const colours = iconColours(await readFile(join(process.cwd(), "src/app/tokens.css"), "utf8"));

export default function AppleIcon(): ImageResponse {
  return siteIcon(size, colours);
}
