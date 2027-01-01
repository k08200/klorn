import { expect, test } from "@playwright/test";

test.describe("Navigation", () => {
  // The landing and its nav left the app (#719); sign-in is the signed-out page
  // and its Legal nav is the only one there.
  test("the sign-in page's Legal nav leads to Privacy and Terms", async ({ page, request }) => {
    for (const [name, path] of [
      ["Privacy", "/privacy"],
      ["Terms", "/terms"],
    ]) {
      // `next dev` compiles a page on its first request; do that before the click.
      await request.get(path);
      await page.goto("/login");
      const legal = page.getByRole("navigation", { name: "Legal" });
      await legal.getByRole("link", { name, exact: true }).click();
      await expect(page).toHaveURL(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
  });

  test("the brand mark links home, which brings a signed-out visitor back", async ({ page }) => {
    await page.goto("/reset-password");
    const brand = page.getByRole("link", { name: "Klorn", exact: true });
    await expect(brand).toHaveAttribute("href", "/");
    await brand.click();
    await expect(page).toHaveURL("/login");
  });
});
