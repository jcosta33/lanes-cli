import json
import os
import subprocess
import tempfile
from pathlib import Path

binary = Path(__file__).resolve().parent.parent / 'dist' / 'standalone-probe'
with tempfile.TemporaryDirectory() as outside:
    result = subprocess.run([str(binary), '--json'], cwd=outside,
                            env={'PATH': '/usr/bin:/bin'}, check=True,
                            capture_output=True, text=True)
assert json.loads(result.stdout) == {'marker': 'standalone-ok'}, result.stdout
print('Standalone JSON outside checkout passed')
