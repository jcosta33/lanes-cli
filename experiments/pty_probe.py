import os
import fcntl
import struct
import termios
import pty
import select
import subprocess
import sys
import time
from pathlib import Path

binary = Path(__file__).resolve().parent.parent / 'dist' / 'ink-probe'
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
process = subprocess.Popen([str(binary)], stdin=slave, stdout=slave, stderr=slave,
                           env={**os.environ, 'TERM': 'xterm'})
os.close(slave)
output = bytearray()
deadline = time.monotonic() + 10
stage = 0
try:
    while time.monotonic() < deadline:
        ready, _, _ = select.select([master], [], [], 0.1)
        if ready:
            try:
                chunk = os.read(master, 4096)
            except OSError:
                break
            if not chunk:
                break
            output.extend(chunk)
        if stage == 0 and b'input-ready' in output:
            os.write(master, b'j')
            stage = 1
        if stage == 1 and b'> second' in output:
            os.write(master, b'\r')
            stage = 2
        if process.poll() is not None:
            break
    if process.poll() is None:
        raise AssertionError(f'Ink probe timed out: {bytes(output)!r}')
    assert process.returncode == 0, (process.returncode, bytes(output))
    assert b'selected:second' in output, bytes(output)
    print('Ink TTY selection passed')
finally:
    if process.poll() is None:
        process.kill()
        process.wait()
    os.close(master)
