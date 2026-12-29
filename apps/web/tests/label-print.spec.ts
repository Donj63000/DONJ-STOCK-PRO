/**
 * Je vérifie le papier par les trois entrées du logiciel. L’aperçu à l’écran peut être correct
 * alors qu’un parent masqué fait disparaître le QR à l’impression. Tout reste simulé.
 */
import { expect, test, type Page } from "@playwright/test";

const pallet = "PAL-2026-000001";
const position = "DEPOT-RECEPTION-01";

/** Ces images de dimensions connues vérifient la mise en page sans produire de vrais codes. */
function sampleImage(width: number, height: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Le compte opérateur accède à sa première étiquette, le responsable aux deux autres parcours. */
async function mockPrintSession(page: Page, role: "OPERATOR" | "STOCK_MANAGER", code: string): Promise<void> {
  await page.route("**/*", async route => {
    const request = route.request();
    if (!["xhr", "fetch"].includes(request.resourceType())) return route.continue();
    const path = new URL(request.url()).pathname.replace(/^\/api\//u, "/");
    if (path === "/auth/session") {
      return route.fulfill({ json: {
        user: { id: "1", username: "test", displayName: "Compte de test", roles: [role] },
        csrfToken: "test",
      } });
    }
    if (path === "/installation") return route.fulfill({ json: { companyName: "Entrepôt de test", sites: [], version: 1 } });
    if (path === "/health") return route.fulfill({ json: { status: "ok" } });
    if (path === "/scan/resolve") {
      return route.fulfill({ json: { kind: "POSITION", code, position: { code, kind: "RECEIVING_DOCK", label: "Quai", status: "AVAILABLE" } } });
    }
    if (path.startsWith("/labels/") && request.method() === "GET") return route.fulfill({ json: { jobs: [], total: 0 } });
    if (path.endsWith(`/${code}/print-jobs`) || path.endsWith(`/${code}/first-print-job`)) {
      return route.fulfill({ json: {
        job: { id: "1", targetCode: code, status: "REQUESTED" },
        label: {
          title: "Test", code, widthMm: 90, heightMm: 50, textLines: [code],
          qrDataUri: sampleImage(80, 80), barcodeDataUri: sampleImage(180, 40),
        },
      } });
    }
    return route.fulfill({ status: 404, json: { message: "Requête inattendue dans la simulation." } });
  });
}

/** Je bascule le média CSS sans ouvrir l’imprimante et je vérifie que les commandes reviennent ensuite. */
async function checkPaper(page: Page, code: string): Promise<void> {
  const label = page.locator(".print-label-card");
  await expect(label).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(label).toBeVisible();
  await expect(label.getByRole("heading", { name: code })).toBeVisible();
  await expect(page.locator("button:visible, input:visible, summary:visible, .ui-steps:visible, .app-topbar:visible")).toHaveCount(0);
  const box = await label.boundingBox();
  expect(box?.width).toBeCloseTo(90 * 96 / 25.4, 0);
  expect(box?.height).toBeCloseTo(50 * 96 / 25.4, 0);
  for (const prefix of ["QR", "Code barre"]) {
    const picture = label.getByAltText(`${prefix} ${code}`);
    await expect(picture).toBeVisible();
    expect(await picture.evaluate(image => {
      const bounds = image.closest("article")?.getBoundingClientRect();
      const rect = image.getBoundingClientRect();
      return bounds && rect.top >= bounds.top && rect.bottom <= bounds.bottom && rect.left >= bounds.left && rect.right <= bounds.right;
    })).toBe(true);
  }
  const qr = await label.getByAltText(`QR ${code}`).boundingBox();
  const barcode = await label.getByAltText(`Code barre ${code}`).boundingBox();
  expect(qr && barcode && qr.x + qr.width <= barcode.x).toBe(true);
  await page.emulateMedia({ media: "screen" });
  await expect(page.locator(".app-topbar")).toBeVisible();
}

test("le volet d’impression du scanner conserve la planche seule sur le papier", async ({ page }) => {
  await mockPrintSession(page, "STOCK_MANAGER", position);
  await page.goto("/?view=scan");
  await page.getByLabel("Code scan manuel").fill(position);
  await page.getByLabel("Code scan manuel").press("Enter");
  await page.locator(".scan-print-secondary summary").click();
  await page.locator(".scan-print-secondary").getByRole("button", { name: /Pr[eé]parer [eé]tiquette/u }).click();
  await checkPaper(page, position);
});

test("la première étiquette de réception exclut le formulaire de l’opérateur", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 844 });
  await mockPrintSession(page, "OPERATOR", pallet);
  await page.goto("/?view=labels");
  await page.getByLabel("Code de votre palette").fill(pallet);
  await page.getByRole("button", { name: "Ouvrir cette réception" }).click();
  await page.getByRole("button", { name: "Préparer ma première étiquette" }).click();
  await checkPaper(page, pallet);
});

test("la page Étiquettes garde ses dimensions et ses deux codes à l’impression", async ({ page }) => {
  await mockPrintSession(page, "STOCK_MANAGER", pallet);
  await page.goto("/?view=labels");
  await page.getByLabel("Code palette etiquette generale").fill(pallet);
  await page.getByLabel("Preparer etiquette generale").click();
  await checkPaper(page, pallet);
});
