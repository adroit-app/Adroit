# Use GNOME's suspend inhibitor while sessions run

Status: Accepted

## Context

GNOME's power manager has an automatic-suspend timer of its own. Preventing
logind from idling does not prevent that timer from firing. GNOME's idle
inhibitor also affects screen blanking and locking.

## Decision

Use GNOME's suspend inhibitor while sessions run, preserving the desktop's
normal screen-lock policy.

## Alternatives considered

- Hold only logind's idle inhibitor. GNOME can still suspend the machine.
- Hold GNOME's idle inhibitor. It interferes with automatic screen locking.

## Consequences

- GNOME can require operating-system confirmation or authorization for a
  manual suspension while the inhibitor is held.
- Turning off idle-sleep prevention for new hosts also avoids that inhibitor.
