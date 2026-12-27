# Work requests between conversations

A peer can ask another conversation to work. A work grant belongs to the
user: it allows a particular sender to make work requests to a particular
recipient, across host replacement and continuation. It grants no native
agent permission, never answers an approval dialog, and does not turn the
peer's words into the user's instructions. A recipient cannot pass that
authority on to another conversation. The words of a conversation's
[parent](families.md) are the exception: they count as the user's.

The machine remembers which authenticated conversation opened a session.
That opener, and the conversation's parent, may request work from it by default.
The user can override or restore this default in the recipient's Messages,
at the session it is about, once the two have spoken.

A request without a work grant arrives as information. The grant and live
machine settings are checked when the receiving host hands it to the agent;
a change while the request is pending applies to that handover. A change
cannot recall words already handed over or rewrite their retained handling.
The enqueue receipt reports the current policy, not a promise of future
handling or completion.

## Machine settings

The machine's settings file accepts these booleans, both defaulting to true:

```toml
[delegation]
enabled = true
requests = true
```

The machine's General settings page sets both.

`enabled` permits starting sessions through MCP. It does not disable starting
a session from a window or receiving peer messages. `requests` permits work
requests under their pair grants; when false they arrive as information.
Unreadable or missing active settings disable MCP starts and make requests
information only. On first server startup without a settings file, Adroit
creates an empty settings file with the defaults.
Hosts read the live setting even while the supervising server is absent.
Changing these settings does not alter an agent's own permission policy.

## Window stream

An admitted window opens `requests`, sends one JSON object, and reads one
newline-terminated JSON reply, possibly split across Link messages:

```json
{"op":"read","session":"<session id or code>"}
{"op":"grant","session":"<recipient id or code>","sender":"<sender id or code>","allowed":true}
{"op":"parent","session":"<child id or code>","parent":"<parent id or code>"}
{"op":"configure","session":"<session id or code>","key":"requests","value":false}
```

`grant.allowed` is true, false, or null to restore the default. `parent.parent`
is null to leave the session without one. `configure.key`
is `enabled` or `requests`. Each successful response has `op: "policy"`,
`settings` with those two booleans, nullable `opened_by` and `parent` parties,
and `requesters`.
Each requester has a `sender` party, effective `allowed`, and nullable
explicit `choice`. Parties have the same fields as correspondence parties.
A refusal has `op: "refused"` and `reason`. This stream is available only to
admitted windows; an agent's private MCP entrance cannot change work grants.
