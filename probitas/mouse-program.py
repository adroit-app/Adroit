"""A disposable raw-tty program for the real terminal mouse browser contract."""

import json
import os
import re
import select
import signal
import sys
import termios
import tty


REPORT = re.compile(rb"\x1b\[<(\d+);(\d+);(\d+)([Mm])")
BASELINE = "SELECT: 日本語 pointer selection baseline END_SELECT"


def main():
    fd = sys.stdin.fileno()
    saved = termios.tcgetattr(fd)
    count = 0
    pending = b""
    running = True
    with open(sys.argv[1], "w", encoding="utf-8", buffering=1) as record:
        def log(value):
            record.write(json.dumps(value, ensure_ascii=False) + "\n")
            record.flush()

        def output(text):
            os.write(sys.stdout.fileno(), text.encode("utf-8"))

        def leave(_signum, _frame):
            nonlocal running
            running = False

        signal.signal(signal.SIGTERM, leave)
        signal.signal(signal.SIGINT, leave)
        try:
            tty.setraw(fd)
            output("\x1b[2J\x1b[H\x1b[?1002h\x1b[?1006h")
            output("MOUSE_READY\r\n" + BASELINE + "\r\n")
            output("DRAG: program mouse input row\r\n")
            output("Press b for a barrier; q exits.\r\n")
            log({"type": "ready", "pid": os.getpid()})
            while running:
                readable, _, _ = select.select([fd], [], [], 0.2)
                if not readable:
                    continue
                part = os.read(fd, 4096)
                if not part:
                    break
                pending += part
                while pending:
                    event = REPORT.match(pending)
                    if event:
                        code, x, y = (int(event[index]) for index in (1, 2, 3))
                        phase = "release" if event[4] == b"m" else "press"
                        count += 1
                        log({"type": "mouse", "code": code, "x": x, "y": y, "phase": phase})
                        output(f"\x1b[6;1H\x1b[2KEVENT {count} code={code} x={x} y={y} {phase}\x1b[8;1H")
                        pending = pending[event.end():]
                    elif pending.startswith(b"\x1b[<") and len(pending) < 64:
                        break
                    else:
                        key, pending = pending[:1], pending[1:]
                        if key == b"q":
                            running = False
                            break
                        if key == b"b":
                            log({"type": "barrier", "mouse_count": count})
                            output(f"\x1b[7;1H\x1b[2KBARRIER {count}\x1b[8;1H")
        finally:
            output("\x1b[?1002l\x1b[?1006l")
            termios.tcsetattr(fd, termios.TCSANOW, saved)
            output("\x1b[2J\x1b[HMOUSE_DONE\r\n" + BASELINE + "\r\n")
            log({"type": "done", "mouse_count": count})


if __name__ == "__main__":
    main()
