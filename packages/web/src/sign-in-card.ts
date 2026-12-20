// The Chat's sign-in card, answered with the sign-in of the agent's profile:
// the Chat cannot tell that the user signed in, so it is told here.

import type { ChatController, SignInMethod } from "@adroit-app/chat-core";
import type { SignIn } from "./sign-in.ts";

/** The part of `<adroit-chat>` its sign-in card is answered through. */
export interface SignInChat {
  readonly controller: Pick<ChatController, "state" | "signedIn"> | null;
  terminalSignIn: ((method: SignInMethod) => Promise<string | null>) | null;
}

export interface SignInCard {
  /** Lets the card go when the machine says the account is signed in. */
  check(): Promise<void>;
  close(): void;
}

/** Answers the sign-in card of `chat` with `signIn`, through every session it is connected to. */
export function answerSignIn(chat: SignInChat, signIn: SignIn): SignInCard {
  chat.terminalSignIn = async () => {
    await signIn.open();
    return null;
  };
  const check = async () => {
    const { controller } = chat;
    const asked = controller?.state.signIn;
    if (!asked || !(await signIn.signedIn())) return;
    if (controller.state.signIn === asked) controller.signedIn();
  };
  return { check, close: signIn.onMaybeSignedIn(() => void check()) };
}
