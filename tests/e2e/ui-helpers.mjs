import { setTimeout as delay } from "node:timers/promises";

export async function chooseSelect(trigger, optionName) {
  await trigger.click();
  const option =
    typeof optionName === "string"
      ? trigger.page().getByRole("option", { name: optionName, exact: true })
      : trigger.page().getByRole("option", { name: optionName });
  await option.click();
}

/**
 * Replaces the old native window.confirm auto-accept listener. The app now
 * renders confirmation requests as shadcn AlertDialogs with role=alertdialog.
 */
export function installAlertDialogAutoAccept(page) {
  const messages = [];
  let stopped = false;
  const done = (async () => {
    while (!stopped) {
      const dialog = page.getByRole("alertdialog");
      try {
        if (
          (await dialog.count()) > 0 &&
          (await dialog.isVisible())
        ) {
          messages.push(await dialog.innerText());
          await dialog
            .locator('[data-slot="alert-dialog-action"]')
            .click({ timeout: 2_000 });
          await dialog
            .waitFor({ state: "hidden", timeout: 2_000 })
            .catch(() => {});
        }
      } catch {
        // The dialog can close between the visibility check and the click.
      }
      await delay(25);
    }
  })();

  return {
    messages,
    stop: async () => {
      stopped = true;
      await done;
    },
  };
}
