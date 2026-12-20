// When the Chat's sign-in card goes: the Chat keeps it until it is told the
// user signed in, so what else shows that is told to it here.

import {
  AUTH_REQUIRED,
  type ChatController,
  type ChatState,
  lastTurn,
  type SignInMethod,
  type SignIn as SignInState,
} from "@adroit-app/chat-core";
import type { SignIn } from "./sign-in.ts";

/** The part of `<adroit-chat>` its sign-in card is answered through. */
export interface SignInChat {
  readonly controller: Pick<
    ChatController,
    "state" | "subscribe" | "signedIn" | "dismissRetry"
  > | null;
  terminalSignIn: ((method: SignInMethod) => Promise<string | null>) | null;
  addEventListener(type: "controller-change", listener: () => void): void;
}

export interface SignInCard {
  /** Lets the card go when the machine says the account is signed in. */
  check(): Promise<void>;
  close(): void;
}

/** Answers the sign-in card of `chat` with `signIn`, through every session it is connected to. */
export function answerSignIn(chat: SignInChat, signIn: SignIn): SignInCard {
  chat.terminalSignIn = async () => {
    const signing = await signIn.open();
    if (!signing.readable) return null;
    // Once this settles the Chat asks for Continue, now or when it next needs
    // a sign-in; the card goes by the terminal's end instead.
    return new Promise<null>(() => {});
  };
  const check = async () => {
    const { controller } = chat;
    const asked = controller?.state.signIn;
    if (!asked || !(await signIn.signedIn())) return;
    if (controller.state.signIn === asked) controller.signedIn();
  };
  let unsubscribe: (() => void) | undefined;
  const take = () => {
    unsubscribe?.();
    unsubscribe = chat.controller ? letGoOnWork(chat.controller) : undefined;
  };
  chat.addEventListener("controller-change", take);
  take();
  const forget = signIn.onMaybeSignedIn(() => void check());
  return {
    check,
    close() {
      unsubscribe?.();
      forget();
    },
  };
}

/** Lets the card of `controller` go once the agent worked after what raised it. */
function letGoOnWork(controller: NonNullable<SignInChat["controller"]>): () => void {
  let raised: SignInState | null = null;
  /** The turn the card was raised by or after; none when no turn came before it. */
  let turn: string | undefined;
  /** Whether `turn` failed for want of the sign-in, not a prompt refused after it. */
  let byTurn = false;
  let answered: string | undefined;
  const changed = () => {
    const { state } = controller;
    if (state.signIn === null) {
      if (raised !== null && byTurn) answered = turn;
      raised = null;
      return;
    }
    if (state.signIn !== raised) {
      raised = state.signIn;
      byTurn = raised.retry === state.lastSubmission;
      turn = byTurn ? failedTurn(state) : lastTurn(state)?.id;
    }
    // The agent tells its state again, the failure with it, as its background work changes.
    const toldAgain = byTurn && turn !== undefined && turn === answered;
    if (!toldAgain && !workedAfter(state, turn)) return;
    const offered = state.retry !== null;
    controller.signedIn();
    if (byTurn && !offered) controller.dismissRetry();
  };
  const unsubscribe = controller.subscribe(changed);
  changed();
  return unsubscribe;
}

function failedTurn(state: ChatState): string | undefined {
  return state.entries.findLast(
    (entry) => entry.kind === "turn" && entry.error?.code === AUTH_REQUIRED,
  )?.id;
}

/** Whether the agent said or did something in a turn after `turn`. */
function workedAfter(state: ChatState, turn: string | undefined): boolean {
  const { entries } = state;
  const from = entries.findIndex((entry) => entry.kind === "turn" && entry.id === turn);
  if (turn !== undefined && from < 0) return false;
  const next = entries.findIndex((entry, at) => at > from && entry.kind === "turn");
  return (
    next >= 0 &&
    entries
      .slice(next)
      .some(({ kind }) => kind === "agent" || kind === "thought" || kind === "tool")
  );
}
