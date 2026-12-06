# Declare what an extension needs in its manifest

Status: Accepted

## Context

No store exists yet, but one may come, and extensions written before it must
not have to change for it. A host has to know what an extension contributes
before it runs it, and an extension written for one version of the protocol
must not be run against another.

## Decision

An extension comes with a manifest that names it, gives its version and the
range of the protocol it speaks, says where it runs, declares what it
contributes and the permissions it asks for, and holds a place for a
signature. Hosts read the manifest before running the extension.

## Alternatives considered

- Ask the running extension what it contributes and needs. A host would have
  to run code to learn whether it may, and a store could not list an
  extension without running it.

## Consequences

- Permissions only state intent while extensions run as native processes;
  they become enforceable once a runtime that can enforce them is added.
- A signature is carried but not checked until there is something to check it
  against.
