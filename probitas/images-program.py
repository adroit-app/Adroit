"""Own RGBA pixels sent through the pinned native Kitty graphics protocol."""
import base64
import json
import os
import select
import signal
import sys
import termios
import tty

BASELINE = "IMAGE_SELECT 日本語 graphics pointer baseline END_IMAGE"


def main():
    fd = sys.stdin.fileno()
    saved = termios.tcgetattr(fd)
    running = True
    with open(sys.argv[1], "w", encoding="utf-8", buffering=1) as record:
        def output(text):
            os.write(sys.stdout.fileno(), text.encode("utf-8"))

        def log(phase):
            record.write(json.dumps({"phase": phase, "pid": os.getpid()}) + "\n")

        def image(replaced=False):
            pixels = bytes([0, 0, 255, 255, 255, 255, 0, 128] if replaced else [255, 0, 0, 255, 0, 255, 0, 128])
            data = base64.b64encode(pixels).decode("ascii")
            # q=2 suppresses protocol replies; C=1 leaves the cursor at its anchor.
            output("\x1b[2;1H\x1b_Ga=T,t=d,f=32,s=2,v=1,i=99,p=7,c=4,r=2,C=1,z=1,q=2;" + data + "\x1b\\")

        def leave(_signum, _frame):
            nonlocal running
            running = False

        signal.signal(signal.SIGTERM, leave)
        signal.signal(signal.SIGINT, leave)
        try:
            tty.setraw(fd)
            output("\x1b[2J\x1b[H")
            image()
            output("\x1b[2;1H" + BASELINE + "\x1b[6;1HIMAGES_READY\r\n")
            log("ready")
            while running:
                readable, _, _ = select.select([fd], [], [], 0.2)
                if not readable:
                    continue
                part = os.read(fd, 1024)
                if not part:
                    break
                for key in part:
                    if key == ord("r"):
                        image(True)
                        log("replaced")
                    elif key == ord("u"):
                        output("\x1b[2;1H\x1b_Ga=p,i=99,p=7,c=4,r=2,C=1,z=-2147483648,q=2;\x1b\\")
                        log("under-bg")
                    elif key == ord("g"):
                        # An explicit color equal to the native default is still opaque.
                        output("\x1b[2;1H\x1b[48;2;25;35;48mI\x1b[0m")
                        log("explicit-bg")
                    elif key == ord("d"):
                        output("\x1b_Ga=d,d=I,i=99,q=2;\x1b\\")
                        log("deleted")
                    elif key == ord("q"):
                        running = False
                    elif key == ord("b"):
                        log("barrier")
        finally:
            output("\x1b_Ga=d,d=I,i=99,q=2;\x1b\\")
            termios.tcsetattr(fd, termios.TCSANOW, saved)
            output("\x1b[8;1HIMAGES_DONE\r\n")
            log("done")


if __name__ == "__main__":
    main()
