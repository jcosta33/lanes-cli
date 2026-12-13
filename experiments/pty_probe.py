import fcntl
import os
import pty
import select
import signal
import struct
import subprocess
import termios
import time
from pathlib import Path

binary = Path(__file__).resolve().parent.parent / 'dist' / 'ink-probe'
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
initial_attrs = termios.tcgetattr(slave)
process = subprocess.Popen([str(binary)], stdin=slave, stdout=slave, stderr=slave,
                           env={**os.environ, 'TERM': 'xterm'})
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
        if stage == 0 and b'input-ready' in output and b'size:80x24' in output:
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 100, 0, 0))
            os.kill(process.pid, signal.SIGWINCH)
            stage = 1
        if stage == 1 and b'> first size:100x30' in output:
            os.write(master, b'j')
            stage = 2
        if stage == 2 and b'> second size:100x30' in output:
            os.write(master, b'\r')
            stage = 3
        if process.poll() is not None:
            break
    if process.poll() is None:
        raise AssertionError(f'Ink probe timed out at stage {stage}: {bytes(output)!r}')
    assert process.returncode == 0, (process.returncode, bytes(output))
    assert stage == 3 and b'selected:second' in output, bytes(output)
    restored_attrs = termios.tcgetattr(slave)
    assert restored_attrs == initial_attrs, (initial_attrs, restored_attrs)
    print('Ink TTY resize, selection and terminal restoration passed')
finally:
    if process.poll() is None:
        process.kill()
        process.wait()
    os.close(master)
    os.close(slave)
