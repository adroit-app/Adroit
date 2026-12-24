// The rows of the details the keys move through: whatever the tab shown and
// the foot have that can be pressed, whichever view or extension drew it.

const PRESSED = 'a[href], button:not(:disabled), [tabindex="0"]';

// Reached with Tab or with keys of their own, so that a step goes from row to row.
const BESIDE = [
  ".panel-tabs",
  ".detail-acts",
  ".file-find",
  ".file-create",
  ".file-row > .icon-button",
  ".list-row.note",
].join(", ");

/** The tab in sight; none while a machine is described over what has tabs. */
function shownTab(details: HTMLElement): HTMLElement | undefined {
  return [...details.querySelectorAll<HTMLElement>(".details-scroll")].find(
    (tab) => tab.getClientRects().length > 0,
  );
}

/** The rows in sight in `details`, from the top. */
function detailRows(details: HTMLElement): HTMLElement[] {
  return [...details.querySelectorAll<HTMLElement>(PRESSED)].filter(
    (one) =>
      one.closest(BESIDE) === null &&
      one.parentElement?.closest(PRESSED) == null &&
      one.getClientRects().length > 0,
  );
}

/**
 * The row the keys begin on: the one being read, or else the first. A tab still
 * waiting for its rows has none, rather than the foot's, which would leave the
 * keys past the rows once these come.
 */
export function entryRow(details: HTMLElement): HTMLElement | undefined {
  const tab = shownTab(details);
  const rows = detailRows(details).filter((row) => tab === undefined || tab.contains(row));
  return rows.find((row) => row.ariaCurrent === "true") ?? rows[0];
}

/**
 * Moves `step` rows on from `active`, or to the first or last for an infinite
 * step. What scrolls around it is read to its end before a row outside of it
 * is moved to, so that text holding no rows is not stepped over.
 */
export function stepDetails(details: HTMLElement, active: HTMLElement, step: number): void {
  const all = detailRows(details);
  const at = all.findIndex((row) => row.contains(active));
  const on =
    step === Infinity
      ? all.length - 1
      : step === -Infinity
        ? 0
        : at >= 0
          ? at + step
          : besideRow(all, active, step);
  const row = all[on];
  const scrolled = Number.isFinite(step) ? scrolling(details, active, step) : undefined;
  if (scrolled && !(row && scrolled.contains(row))) {
    scrolled.scrollIntoView({ block: "nearest" });
    scrolled.scrollBy({ top: step * 40 });
    return;
  }
  row?.focus({ focusVisible: true, preventScroll: true });
  row?.scrollIntoView({ block: "nearest" });
}

// What can still scroll by `step` around `active`, or in the tab while the
// keys are on no row: a view that fills its tab scrolls within itself.
function scrolling(
  details: HTMLElement,
  active: HTMLElement,
  step: number,
): HTMLElement | undefined {
  const scrolls = (one: HTMLElement) =>
    (step > 0 ? one.scrollHeight - one.clientHeight - one.scrollTop >= 1 : one.scrollTop > 0) &&
    /auto|scroll/.test(getComputedStyle(one).overflowY);
  const within = (one: HTMLElement) =>
    [one, ...one.querySelectorAll<HTMLElement>("*")].find(scrolls);
  // What a row opens to stands after it, not around it.
  const opened = active.parentElement?.querySelector<HTMLElement>(
    ":scope > .detail-row:focus + .detail-open:not([hidden])",
  );
  const reading = step > 0 && opened ? within(opened) : undefined;
  if (reading) return reading;
  for (let one: HTMLElement | null = active; one && one !== details; one = one.parentElement)
    if (scrolls(one)) return one;
  const tab = active === details ? shownTab(details) : undefined;
  return tab && within(tab);
}

// From a button or field beside the rows, the nearest row that way.
function besideRow(all: readonly HTMLElement[], active: HTMLElement, step: number): number {
  if (all.some((row) => active.contains(row))) return 0;
  const next = all.findIndex(
    (row) => (active.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  );
  if (step > 0) return next < 0 ? all.length : next;
  return (next < 0 ? all.length : next) - 1;
}
