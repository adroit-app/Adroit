# Metrics

A window measures how fast it reacts while it is used, and the machine it
belongs to keeps the times, so that work on Adroit's speed starts from what
was slow in use and is judged by what became faster.

What is kept of a reaction is its kind, such as the next tab, typing in a text field or a drag;
how long it took until the frame that shows it, and how much of that was work;
whether agents worked meanwhile; and the version and kind of the window. What
is typed, opened or shown is not kept. Keys typed to a terminal are
not measured, as what they show waits for the program in it. While agents work, the time between
frames is measured now and then as well.

The times stay in the state folder of the window's own machine, and Adroit
sends them nowhere else. Those older than 90 days are never
shown, and are deleted when the machine next keeps or shows any.

```console
$ adroit metrics [--days <n>] [--json]
```

It shows each kind of reaction with its median, its 95th percentile and its
longest time in milliseconds, with the versions of the last days asked for
under each other. `--json` prints the same with every time and its count.
Times over 40 ms are rounded up by at most a twentieth.
