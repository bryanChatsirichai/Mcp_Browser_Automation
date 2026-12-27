// save_page_as_pdf: the page as a PDF file, saved like any other download of the agent's.
// Design: docs/Status/How-it-works/downloads.md.

import { sendCdpCommand } from "../../cdp/cdp.js";
import { saveFile } from "./downloads.js";
import type { DownloadInfo } from "./downloads.js";

const MAX_NAME = 100;

/** Prints the tab's page and hands the file to Chrome's downloads; `title` names it. */
export async function savePdf(
  tabId: number,
  title: string,
  deadline: number,
): Promise<{ download: DownloadInfo; note?: string }> {
  const { data } = await sendCdpCommand(tabId, "Page.printToPDF", {
    printBackground: true,
    preferCSSPageSize: true,
  });
  return saveFile(
    tabId,
    pdfName(title),
    `data:application/pdf;base64,${data}`,
    deadline,
  );
}

/**
 * A file name from a page title. Chrome ignores a suggested name that holds a character no file
 * name may have, and would then save the file without asking.
 */
export function pdfName(title: string): string {
  const name = title
    .replace(/["~*/:<>?\\|%\p{C}]/gu, " ")
    .replace(/\s+/g, " ")
    .slice(0, MAX_NAME)
    .replace(/^[. ]+|[. ]+$/g, "");
  return `${name || "page"}.pdf`;
}
