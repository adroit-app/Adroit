"""A raw tty producer for native OSC palette and DECSCUSR appearance changes."""
import json
import os
import select
import signal
import sys
import termios
import tty


def main():
    fd = sys.stdin.fileno()
    saved = termios.tcgetattr(fd)
    running = True
    commands = {
        "p": ("\x1b]4;1;#123456\x1b\\", "palette"),
        "d": ("\x1b]10;#234567\x1b\\\x1b]11;#345678\x1b\\", "defaults"),
        "x": ("\x1b]104;1\x1b\\\x1b]110\x1b\\\x1b]111\x1b\\", "reset"),
        "c": ("\x1b]12;#abcdef\x1b\\", "cursor-color"),
        "k": ("\x1b]112\x1b\\", "cursor-reset"),
        "b": ("\x1b[1 q", "blink"),
        "s": ("\x1b[2 q", "steady"),
        "u": ("\x1b[4 q", "underline"),
        "r": ("\x1b[6 q", "bar"),
    }
    with open(sys.argv[1], "w", encoding="utf-8", buffering=1) as record:
        def output(text):
            os.write(sys.stdout.fileno(), text.encode("utf-8"))

        def log(phase):
            record.write(json.dumps({"phase": phase, "pid": os.getpid()}) + "\n")

        def leave(_signum, _frame):
            nonlocal running
            running = False

        signal.signal(signal.SIGTERM, leave)
        signal.signal(signal.SIGINT, leave)
        try:
            tty.setraw(fd)
            output("\x1b[2J\x1b[H\x1b[31mPALETTE_RED\x1b[0m\r\nDEFAULT_TEXT 日本語\r\nAPPEARANCE_READY\x1b[4;1H#\x1b[4;1H\x1b[2 q")
            log("ready")
            while running:
                readable, _, _ = select.select([fd], [], [], 0.2)
                if not readable:
                    continue
                part = os.read(fd, 1024)
                if not part:
                    break
                for code in part:
                    key = chr(code)
                    if key == "q":
                        running = False
                    elif key in commands:
                        escape, phase = commands[key]
                        # Only native appearance controls: never repaint the existing text.
                        output(escape)
                        log(phase)
        finally:
            output("\x1b]104;1\x1b\\\x1b]110\x1b\\\x1b]111\x1b\\\x1b]112\x1b\\\x1b[2 q")
            termios.tcsetattr(fd, termios.TCSANOW, saved)
            output("\x1b[6;1HAPPEARANCE_DONE\r\n")
            log("done")


if __name__ == "__main__":
    main()
