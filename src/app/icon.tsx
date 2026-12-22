import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ImageResponse } from "next/og";
import { ICON_SIZE, iconColours, siteIcon } from "@/lib/site-icon";

export const size = ICON_SIZE;
export const contentType = "image/png";

const colours = iconColours(await readFile(join(process.cwd(), "src/app/tokens.css"), "utf8"));

export default function Icon(): ImageResponse {
  return siteIcon(size, colours);
}
