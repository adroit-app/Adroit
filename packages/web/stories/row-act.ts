import { userEvent } from "storybook/test";

/**
 * Presses `button` of a row, which the row shows only to a pointer over it or
 * the focus in it. The events a play sends do not move the browser's pointer,
 * so the focus comes first, as it does from the keyboard.
 */
export async function pressRowAct(button: HTMLElement): Promise<void> {
  button.focus();
  await userEvent.click(button);
}
